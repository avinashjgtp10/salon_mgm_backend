import pool from "../../config/database";
// Money read for display has refunds already taken off — see refunds.netPool.ts.
import netPool from "../refunds/refunds.netPool";
import bcrypt from "bcrypt";
import { purgeSalon, clearSalonData as clearSalonDataRows, salonTransactionHistory } from "../salons/salons.repository";
import { getPlatformSalonId } from "../client-announcements/platform-salon";

// Soft-delete ("archive") columns on salons. The migration (Migration/add_salon_soft_delete.sql) is not auto-run, so the first use adds
// them itself, the same way the support module does.
let deletionColumns: Promise<void> | null = null;
export function ensureSalonDeletionColumns(): Promise<void> {
  if (!deletionColumns) {
    deletionColumns = pool
      .query(
        `ALTER TABLE salons
           ADD COLUMN IF NOT EXISTS deleted_at       TIMESTAMPTZ,
           ADD COLUMN IF NOT EXISTS deleted_by       UUID,
           ADD COLUMN IF NOT EXISTS deletion_reason  TEXT,
           ADD COLUMN IF NOT EXISTS deleted_user_ids UUID[]`
      )
      .then(() => undefined)
      .catch((err) => { deletionColumns = null; throw err; });
  }
  return deletionColumns;
}

export const superAdminRepository = {

  // ── AUTH ──────────────────────────────────────────────────────────────────────

  async findSuperAdminByEmail(email: string) {
    const { rows } = await pool.query(
      `SELECT id, email, password_hash, first_name, last_name, role, is_active
       FROM users WHERE email = $1 AND role = 'super_admin' LIMIT 1`,
      [email]
    );
    return rows[0] || null;
  },

  // ── FREQUENT LOGINS ──────────────────────────────────────────────────────────

  async getFrequentLogins(limit = 10) {
    const { rows } = await pool.query(`
      SELECT
        u.id,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS name,
        u.email,
        u.role,
        u.last_login,
        COALESCE(u.login_count, 0)                              AS login_count,
        u.is_active,
        COALESCE(s.business_name, s.slug, NULL)                 AS salon_name
      FROM users u
      LEFT JOIN salons s ON s.owner_id = u.id
      WHERE u.role != 'super_admin'
        AND COALESCE(u.login_count, 0) > 0
      ORDER BY u.login_count DESC, u.last_login DESC
      LIMIT $1
    `, [limit]);
    return rows;
  },

  // ── USERS WITHOUT SUBSCRIPTION ────────────────────────────────────────────

  async getUsersWithoutSubscription(limit = 20) {
    const { rows } = await pool.query(`
      SELECT
        u.id,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS name,
        u.email,
        u.role,
        u.last_login,
        COALESCE(u.login_count, 0)                              AS login_count,
        u.created_at,
        u.is_active,
        COALESCE(s.business_name, s.slug, NULL)                 AS salon_name,
        s.id                                                     AS salon_id
      FROM users u
      LEFT JOIN salons s ON s.owner_id = u.id
      WHERE u.role IN ('salon_owner', 'admin')
        AND u.is_active = true
        -- Real plans (trial, paid, super-admin granted) live in \`subscriptions\`,
        -- not the legacy billing_subscriptions. Same "active" rule the Branch
        -- Owner portal uses: active/trialing and not past its end date.
        AND NOT EXISTS (
          SELECT 1 FROM subscriptions sub
          WHERE sub.salon_id = s.id
            AND (
              (sub.status = 'active'   AND (sub.current_period_end IS NULL OR sub.current_period_end > NOW()))
              OR
              (sub.status = 'trialing' AND (sub.trial_end          IS NULL OR sub.trial_end          > NOW()))
            )
        )
        AND s.id IS NOT NULL
      ORDER BY u.last_login DESC NULLS LAST
      LIMIT $1
    `, [limit]);
    return rows;
  },

  // ── RECENT LOGINS ────────────────────────────────────────────────────────────

  async getRecentLogins(limit = 10) {
    const { rows } = await pool.query(`
      SELECT
        u.id,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS name,
        u.email,
        u.role,
        u.last_login,
        u.is_active,
        COALESCE(s.business_name, s.slug, NULL)                 AS salon_name
      FROM users u
      LEFT JOIN salons s ON s.owner_id = u.id
      WHERE u.role != 'super_admin'
        AND u.last_login IS NOT NULL
      ORDER BY u.last_login DESC
      LIMIT $1
    `, [limit]);
    return rows;
  },

  // ── STATS ─────────────────────────────────────────────────────────────────────

  async getStats() {
    const { rows } = await netPool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM salons)                                               AS total_salons,
        (SELECT COUNT(*)::int FROM salons WHERE is_active = true)                        AS active_salons,
        (SELECT COUNT(*)::int FROM salons WHERE is_active = false)                       AS inactive_salons,
        (SELECT COUNT(*)::int FROM users  WHERE role != 'super_admin')                   AS total_users,
        (SELECT COUNT(*)::int FROM users  WHERE role = 'salon_owner')                    AS total_owners,
        (SELECT COUNT(*)::int FROM users  WHERE role = 'staff')                          AS total_staff,
        (SELECT COUNT(*)::int FROM users  WHERE role = 'client')                         AS total_clients,
        (SELECT COALESCE(SUM(net_amount), 0)::numeric
           FROM payments WHERE status IN ('completed','partial'))                         AS total_revenue,
        (SELECT COALESCE(SUM(net_amount), 0)::numeric
           FROM payments
           WHERE status IN ('completed','partial')
             AND created_at >= date_trunc('month', NOW()))                               AS mrr,
        (SELECT COUNT(*)::int FROM appointments)                                         AS total_bookings,
        -- IST-aware "today" — bare DATE(created_at) = CURRENT_DATE compared
        -- in the DB session's UTC, rolling over at 5:30am IST instead of
        -- midnight IST. For the first ~5.5 hours of every IST day this
        -- silently reported ₹0/zero counts for genuinely-today activity —
        -- same fix already applied to salon-dashboard.repository.ts and
        -- branch-owner.repository.ts's equivalent "today" queries.
        (SELECT COUNT(*)::int FROM appointments
           WHERE (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS bookings_today,
        (SELECT COUNT(*)::int FROM users
           WHERE role != 'super_admin'
             AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS signups_today,
        (SELECT COUNT(*)::int FROM users
           WHERE role = 'client'
             AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS new_clients_today,
        (SELECT COALESCE(SUM(net_amount), 0)::numeric
           FROM payments
           WHERE status IN ('completed','partial')
             AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS revenue_today,
        (SELECT COUNT(*)::int FROM users
           WHERE role != 'super_admin' AND created_at >= NOW() - INTERVAL '7 days')     AS signups_this_week,
        (SELECT COUNT(*)::int FROM users
           WHERE role != 'super_admin' AND created_at >= date_trunc('month', NOW()))    AS signups_this_month,
        (SELECT COUNT(*)::int FROM payments WHERE status = 'failed')                     AS failed_payments,
        (SELECT COUNT(*)::int FROM salons WHERE created_at >= date_trunc('month', NOW())) AS new_salons_this_month,
        (SELECT COUNT(DISTINCT salon_id)::int FROM subscriptions
           WHERE (status = 'active'   AND (current_period_end IS NULL OR current_period_end > NOW()))
              OR (status = 'trialing' AND (trial_end          IS NULL OR trial_end          > NOW()))) AS active_subscriptions
    `);
    return rows[0];
  },

  // ── SALONS ────────────────────────────────────────────────────────────────────

  // Every salon's subscription lifecycle (trial or paid) is tracked in the
  // Razorpay-integrated `subscriptions` table, not `billing_subscriptions`
  // (that one is only ever written by the legacy/manual-comp paid-checkout
  // path and a super-admin "grant days" action, so it's empty for almost
  // every real account) — same reasoning as
  // searchSalonsForSubscriptionPermissions/getSubscriptionPermissionsById
  // above. trial_end/current_period_end cover trial and paid accounts
  // respectively.
  // kind: "real" | "dummy" limits to that group (Super Admin's two Salons pages);
  // omitted = every salon (Overview dashboard).
  async getAllSalonIds(): Promise<string[]> {
    const { rows } = await pool.query(`SELECT id FROM salons`);
    return rows.map((r: { id: string }) => r.id);
  },

  async getAllSalons(search?: string, kind?: "real" | "dummy", deleted: "hide" | "only" | "include" = "hide") {
    await ensureSalonDeletionColumns();
    const param = search ? `%${search}%` : null;
    // Archived (soft-deleted) salons are hidden from the normal lists; "only" is the Deleted view, "include" shows everything.
    const deletedFilter = deleted === "only" ? "AND s.deleted_at IS NOT NULL" : deleted === "include" ? "" : "AND s.deleted_at IS NULL";
    const dummyFilter = kind ? (kind === "dummy" ? "AND s.is_dummy = true" : "AND s.is_dummy = false") : "";
    // The hidden salon behind Client Announcements is SalonOx's own, not a customer: keep it out of these lists.
    const platformSalonId = await getPlatformSalonId().catch(() => null);
    const { rows } = await netPool.query(`
      SELECT
        s.id,
        COALESCE(s.business_name, s.slug, 'Unnamed')                                    AS name,
        u.id                                                                              AS owner_id,
        u.email                                                                           AS owner_email,
        u.phone                                                                           AS owner_phone,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,'')))                         AS owner_name,
        CASE WHEN s.deleted_at IS NOT NULL THEN 'deleted' WHEN s.is_active THEN 'active' ELSE 'inactive' END AS status,
        s.deleted_at,
        s.deletion_reason,
        COALESCE(u.is_onboarding_complete, false)                                       AS is_onboarding_complete,
        -- Meta (WhatsApp Cloud API) setup: complete only when the salon has a saved,
        -- verified connection with every credential present.
        COALESCE((
          SELECT (wc.is_verified = true
                  AND COALESCE(wc.phone_number_id, '') <> ''
                  AND COALESCE(wc.waba_id, '')         <> ''
                  AND COALESCE(wc.access_token, '')    <> '')
          FROM whatsapp_configs wc WHERE wc.salon_id = s.id LIMIT 1
        ), false)                                                                         AS meta_setup_complete,
        s.created_at,
        s.is_dummy,
        NULLIF(CONCAT_WS(', ', NULLIF(TRIM(s.city), ''), NULLIF(TRIM(s.state), ''), NULLIF(TRIM(s.country), '')), '')   AS location,
        (SELECT COUNT(*)::int  FROM staff       WHERE salon_id = s.id)                  AS staff_count,
        (SELECT COUNT(*)::int  FROM clients      WHERE salon_id = s.id)                  AS client_count,
        (SELECT COUNT(*)::int  FROM appointments WHERE salon_id = s.id)                  AS total_bookings,
        COALESCE((
          SELECT SUM(net_amount) FROM payments
          WHERE salon_id = s.id AND status IN ('completed','partial')
        ), 0)::numeric                                                                    AS revenue,
        sub.status                                                                        AS subscription_status,
        sp.name                                                                           AS plan_name,
        -- monthly / quarterly / yearly; a trial has no billing cycle
        CASE WHEN COALESCE(sub.is_trial, false) THEN NULL ELSE sp.billing_cycle END       AS plan_cycle,
        COALESCE(sub.is_trial, false)                                                     AS plan_is_trial,
        COALESCE(sub.trial_end, sub.current_period_end)                                   AS plan_expires_at
      FROM salons s
      LEFT JOIN users u ON u.id = s.owner_id
      LEFT JOIN LATERAL (
        SELECT * FROM subscriptions
        WHERE salon_id = s.id
          AND status NOT IN ('created', 'authenticated')   -- an unfinished Razorpay checkout (created/authenticated) is not a subscription; it must never hide the real one
        ORDER BY created_at DESC
        LIMIT 1
      ) sub ON true
      LEFT JOIN subscription_plans sp ON sp.id = sub.plan_id
      WHERE ($1::text IS NULL
         OR s.business_name ILIKE $1
         OR s.slug          ILIKE $1
         OR u.email         ILIKE $1
         OR u.phone         ILIKE $1
         OR u.first_name    ILIKE $1)
      ${dummyFilter}
      ${deletedFilter}
      AND ($2::text IS NULL OR s.id::text <> $2::text)
      ORDER BY s.created_at DESC
    `, [param, platformSalonId]);

    // Developers assigned to each salon (via its client requirements). Kept as a separate, guarded query so the
    // salons list still loads if the requirements tables are not migrated yet.
    // Direct assignments (Actions > Assign Developer) plus developers on the salon's requirements.
    const devsBySalon = new Map<string, Set<string>>();
    const directIdsBySalon = new Map<string, string[]>();
    const addName = (salonId: string, name: string) => {
      const set = devsBySalon.get(salonId) ?? new Set<string>();
      set.add(name);
      devsBySalon.set(salonId, set);
    };
    try {
      const { rows: reqRows } = await netPool.query(`
        SELECT DISTINCT r.salon_id, d.name
        FROM client_requirements r
        JOIN client_requirement_assignees cra ON cra.requirement_id = r.id
        JOIN developers d ON d.id = cra.developer_id
      `);
      for (const d of reqRows) addName(d.salon_id, d.name);
    } catch {
      /* requirements tables missing: no developer info */
    }
    try {
      const { rows: directRows } = await netPool.query(`
        SELECT sd.salon_id, d.id, d.name FROM salon_developers sd JOIN developers d ON d.id = sd.developer_id
      `);
      for (const d of directRows) {
        addName(d.salon_id, d.name);
        directIdsBySalon.set(d.salon_id, [...(directIdsBySalon.get(d.salon_id) ?? []), d.id]);
      }
    } catch {
      /* salon_developers not created yet: nothing assigned directly */
    }
    return rows.map((r) => ({
      ...r,
      developers: [...(devsBySalon.get(r.id) ?? [])].sort((a, b) => a.localeCompare(b)),
      assigned_developer_ids: directIdsBySalon.get(r.id) ?? [],
    }));
  },

  // Owner (from salons.owner_id/users) plus every row in `staff` for this
  // salon, each with lifetime revenue attributed the same way the
  // salon-owner-facing dashboard does it (sales.staff_id / sale_items.staff_id,
  // falling back to open partial payments via appointments.staff_id — see
  // salon-dashboard.repository.ts::getStaffRevenue).
  async getSalonStaff(salonId: string) {
    const { rows } = await netPool.query(`
      WITH sales_rows AS (
        SELECT COALESCE(si.staff_id, sl.staff_id) AS staff_id,
               COALESCE(si.total_price, sl.total_amount)::numeric AS amount
        FROM sales sl
        LEFT JOIN sale_items si ON si.sale_id = sl.id
        WHERE sl.salon_id = $1
          AND sl.status = 'completed'
      ),
      open_partial_rows AS (
        SELECT a.staff_id, p.paid_amount::numeric AS amount
        FROM payments p
        JOIN appointments a ON a.id = p.appointment_id
        WHERE p.salon_id = $1
          AND p.status = 'partial'
          AND a.deleted_at IS NULL
          AND a.status NOT IN ('cancelled', 'no-show')
          AND NOT EXISTS (
            SELECT 1 FROM sales s2
            WHERE s2.appointment_id = p.appointment_id AND s2.status = 'completed'
          )
      ),
      revenue_by_staff AS (
        SELECT staff_id, SUM(amount) AS revenue
        FROM (
          SELECT staff_id, amount FROM sales_rows
          UNION ALL
          SELECT staff_id, amount FROM open_partial_rows
        ) x
        WHERE staff_id IS NOT NULL
        GROUP BY staff_id
      )
      SELECT
        u.id,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS name,
        u.email,
        u.phone,
        'owner'                                                  AS role,
        u.is_active,
        u.last_login,
        COALESCE(u.login_count, 0)                                AS login_count,
        0::numeric                                                AS revenue,
        NULL::text AS designation, NULL::text AS employee_code, NULL::text AS employment_type, NULL::text AS gender,
        NULL::text AS branch_name, NULL::text AS joined_date, NULL::text AS invitation_status, NULL::text AS login_role,
        NULL::text AS commission_type, NULL::numeric AS commission_value, NULL::text[] AS specialization, NULL::numeric AS experience_years,
        u.created_at AS created_at,
        0                                                          AS sort_rank
      FROM salons s
      JOIN users u ON u.id = s.owner_id
      WHERE s.id = $1

      UNION ALL

      SELECT
        st.id,
        TRIM(CONCAT(st.first_name,' ',COALESCE(st.last_name,''))) AS name,
        st.email,
        st.phone,
        COALESCE(st.designation, 'staff')                          AS role,
        st.is_active,
        su.last_login                                              AS last_login,
        COALESCE(su.login_count, 0)                                AS login_count,
        COALESCE(rbs.revenue, 0)::numeric                          AS revenue,
        st.designation, st.employee_code, st.employment_type, st.gender,
        (SELECT b.name FROM branches b WHERE b.id = st.branch_id LIMIT 1) AS branch_name,
        st.joined_date::text AS joined_date, st.invitation_status, st.login_role,
        st.commission_type, st.commission_value, st.specialization, st.experience_years,
        st.created_at AS created_at,
        1                                                           AS sort_rank
      FROM staff st
      LEFT JOIN users su ON su.id = st.user_id
      LEFT JOIN revenue_by_staff rbs ON rbs.staff_id = st.id
      WHERE st.salon_id = $1

      ORDER BY sort_rank, revenue DESC
    `, [salonId]);
    return rows.map(({ sort_rank, ...row }) => row);
  },

  async getSalonById(id: string) {
    const { rows } = await pool.query(`
      SELECT
        s.*,
        COALESCE(s.business_name, s.slug, 'Unnamed')                        AS name,
        u.email                                                               AS owner_email,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,'')))             AS owner_name,
        u.phone                                                               AS owner_phone,
        u.id                                                                  AS owner_user_id,
        bs.status                                                             AS subscription_status,
        bp.name                                                               AS plan_name,
        bp.price_per_unit                                                     AS plan_price
      FROM salons s
      LEFT JOIN users u               ON u.id     = s.owner_id
      LEFT JOIN billing_subscriptions bs ON bs.salon_id = s.id AND bs.status IN ('active','trialing')
      LEFT JOIN billing_plans bp      ON bp.id    = bs.plan_id
      WHERE s.id = $1 LIMIT 1
    `, [id]);
    return rows[0] || null;
  },

  async setSalonDummy(id: string, isDummy: boolean) {
    const { rows } = await pool.query(
      `UPDATE salons SET is_dummy = $1, updated_at = NOW() WHERE id = $2 RETURNING id, is_dummy`,
      [isDummy, id]
    );
    return rows[0];
  },

  async setSalonStatus(id: string, isActive: boolean) {
    const { rows } = await pool.query(
      `UPDATE salons SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING id, is_active`,
      [isActive, id]
    );
    return rows[0];
  },

  // Owner contact for the "salon deactivated" email (super-admin.service.ts::
  // setSalonStatus) — separate from setSalonStatus's own RETURNING since that
  // one only touches the salons row and has no reason to join users normally.
  async getSalonOwnerContact(id: string): Promise<{ name: string; owner_email: string | null; owner_name: string | null } | null> {
    const { rows } = await pool.query(`
      SELECT
        COALESCE(s.business_name, s.slug, 'Unnamed')                       AS name,
        COALESCE(NULLIF(s.email, ''), u.email)                             AS owner_email,
        NULLIF(TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))), '') AS owner_name
      FROM salons s
      LEFT JOIN users u ON u.id = s.owner_id
      WHERE s.id = $1
      LIMIT 1
    `, [id]);
    return rows[0] || null;
  },

  // Every salon currently deactivated, for the daily 8am reminder email
  // (salon-deactivation-reminder.scheduler.ts).
  async getAllInactiveSalonsWithOwner() {
    const { rows } = await pool.query(`
      SELECT
        s.id,
        COALESCE(s.business_name, s.slug, 'Unnamed')                       AS name,
        COALESCE(NULLIF(s.email, ''), u.email)                             AS owner_email,
        NULLIF(TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))), '') AS owner_name
      FROM salons s
      LEFT JOIN users u ON u.id = s.owner_id
      WHERE s.is_active = false
    `);
    return rows;
  },

  async forceCompleteOnboarding(id: string) {
    const { rows } = await pool.query(
      `UPDATE users SET is_onboarding_complete = true, updated_at = NOW()
       WHERE id = (SELECT owner_id FROM salons WHERE id = $1)
       RETURNING id`,
      [id]
    );
    return rows[0];
  },

  async getSalonOwnerId(salonId: string): Promise<string | null> {
    const { rows } = await pool.query(
      `SELECT owner_id FROM salons WHERE id = $1 LIMIT 1`,
      [salonId]
    );
    return rows[0]?.owner_id ?? null;
  },

  async getUserForImpersonate(userId: string) {
    const { rows } = await pool.query(`
      SELECT u.id, u.role, u.is_active,
             COALESCE(s.id, st.salon_id) AS salon_id,
             COALESCE(u.is_onboarding_complete, false) AS is_onboarding_complete
      FROM users u
      LEFT JOIN salons s  ON s.owner_id = u.id
      LEFT JOIN staff  st ON st.user_id = u.id
      WHERE u.id = $1 LIMIT 1
    `, [userId]);
    return rows[0] ?? null;
  },

  // ── SALON PERMISSIONS ────────────────────────────────────────────────────────

  async searchSalonsForPermissions(query: string) {
    const param = query ? `%${query.trim()}%` : "%";
    const { rows } = await pool.query(`
      SELECT
        s.id,
        COALESCE(s.business_name, s.slug, 'Unnamed')           AS name,
        s.is_active,
        u.email                                                  AS owner_email,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS owner_name,
        bp.name                                                  AS plan_name,
        ss.value                                                 AS role_permissions
      FROM salons s
      JOIN  users u  ON u.id = s.owner_id
      LEFT JOIN billing_subscriptions bs ON bs.salon_id = s.id AND bs.status IN ('active','trialing')
      LEFT JOIN billing_plans bp ON bp.id = bs.plan_id
      LEFT JOIN salon_settings ss ON ss.salon_id = s.id AND ss.key = 'role_permissions'
      WHERE (
        s.business_name ILIKE $1
        OR s.slug        ILIKE $1
        OR u.email       ILIKE $1
        OR u.first_name  ILIKE $1
        OR u.last_name   ILIKE $1
      )
      ORDER BY s.business_name ASC
      LIMIT 50
    `, [param]);
    return rows;
  },

  async getSalonPermissionsById(salonId: string) {
    const { rows } = await pool.query(`
      SELECT
        s.id,
        COALESCE(s.business_name, s.slug, 'Unnamed')           AS name,
        s.is_active,
        u.email                                                  AS owner_email,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS owner_name,
        bp.name                                                  AS plan_name,
        ss.value                                                 AS role_permissions
      FROM salons s
      JOIN  users u  ON u.id = s.owner_id
      LEFT JOIN billing_subscriptions bs ON bs.salon_id = s.id AND bs.status IN ('active','trialing')
      LEFT JOIN billing_plans bp ON bp.id = bs.plan_id
      LEFT JOIN salon_settings ss ON ss.salon_id = s.id AND ss.key = 'role_permissions'
      WHERE s.id = $1
      LIMIT 1
    `, [salonId]);
    return rows[0] ?? null;
  },

  async updateSalonPermissions(salonId: string, permissions: Record<string, { owner: boolean; staff: boolean; manager?: boolean }>) {
    const value = JSON.stringify(permissions);
    const { rows } = await pool.query(`
      INSERT INTO salon_settings (salon_id, key, value, description)
      VALUES ($1, 'role_permissions', $2, 'Role-level permissions managed by super admin')
      ON CONFLICT (salon_id, key) DO UPDATE
        SET value = EXCLUDED.value, updated_at = NOW()
      RETURNING salon_id, key, updated_at
    `, [salonId, value]);
    return rows[0];
  },

  // ── USERS ─────────────────────────────────────────────────────────────────────

  async createUser(data: {
    first_name: string;
    last_name?: string;
    email: string;
    password_hash: string;
    phone?: string;
    role: string;
    business_name?: string;
    address?: string;
    is_dummy?: boolean;
    createdByUserId?: string;
    /** ISO country code ("AE") and dial code ("+971"), saved as registration saves them. */
    country?: string | null;
    country_code?: string | null;
  }) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const { rows: userRows } = await client.query(`
        INSERT INTO users (first_name, last_name, email, password_hash, phone, role, country, country_code, is_active, is_onboarding_complete)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, false)
        RETURNING id, first_name, last_name, email, phone, role, is_active, created_at
      `, [
        data.first_name,
        data.last_name ?? null,
        data.email.toLowerCase().trim(),
        data.password_hash,
        data.phone ?? null,
        data.role,
        data.country ?? null,
        data.country_code ?? null,
      ]);
      const user = userRows[0];
      let salon: any = null;

      if (data.business_name?.trim() && data.role === "salon_owner") {
        const slug = data.business_name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") + "-" + Date.now();
        const { rows: salonRows } = await client.query(`
          INSERT INTO salons (owner_id, business_name, slug, address, country, is_active, onboarding_completed, is_dummy)
          VALUES ($1, $2, $3, $4, $5, true, false, $6)
          RETURNING *
        `, [user.id, data.business_name.trim(), slug, data.address?.trim() ?? null, data.country ?? null, data.is_dummy === true]);
        salon = salonRows[0] ?? null;
      }

      await client.query("COMMIT");
      return { ...user, salon };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  async getAllUsers(search?: string, role?: string, minLogins?: number) {
    const searchParam    = search    ? `%${search}%` : null;
    const roleParam      = role      || null;
    const minLoginsParam = minLogins ?? null;
    const { rows } = await pool.query(`
      SELECT
        u.id,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS name,
        u.email,
        u.phone,
        u.role,
        u.is_active,
        u.last_login,
        u.created_at,
        COALESCE(u.login_count, 0)                               AS login_count,
        CASE WHEN u.is_active THEN 'active' ELSE 'inactive' END AS status,
        COALESCE(s.business_name, s.slug)                        AS salon_name,
        s.id                                                      AS salon_id,
        (SELECT COUNT(*)::int FROM branch_owner_salons bos
          WHERE bos.branch_owner_id = u.id)                       AS branch_count
      FROM users u
      LEFT JOIN salons s ON s.owner_id = u.id
      WHERE u.role != 'super_admin'
        AND ($1::text IS NULL
          OR u.email      ILIKE $1
          OR u.first_name ILIKE $1
          OR u.last_name  ILIKE $1
          OR u.phone      ILIKE $1)
        AND ($2::text IS NULL OR u.role = $2)
        AND ($3::int  IS NULL OR COALESCE(u.login_count, 0) >= $3)
      ORDER BY u.login_count DESC NULLS LAST, u.created_at DESC
      LIMIT 500
    `, [searchParam, roleParam, minLoginsParam]);
    return rows;
  },

  async setUserStatus(id: string, isActive: boolean) {
    const { rows } = await pool.query(
      `UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING id, is_active`,
      [isActive, id]
    );
    return rows[0];
  },

  // Excludes the row being edited so saving a user's own unchanged email
  // doesn't falsely flag itself as a duplicate.
  async emailTakenByAnotherUser(email: string, excludeUserId: string) {
    const { rows } = await pool.query(
      `SELECT id FROM users WHERE email = $1 AND id != $2 LIMIT 1`,
      [email.toLowerCase().trim(), excludeUserId]
    );
    return !!rows[0];
  },

  // Profile-only edit (name/email/phone) — role, password, and business
  // details each already have their own dedicated flows (setUserRole,
  // resetUserPassword, salon edit), so this deliberately doesn't touch them.
  async updateUser(id: string, data: { first_name: string; last_name?: string; email: string; phone?: string }) {
    const { rows } = await pool.query(
      `UPDATE users
       SET first_name = $1, last_name = $2, email = $3, phone = $4, updated_at = NOW()
       WHERE id = $5
       RETURNING id, first_name, last_name, email, phone, role, is_active`,
      [data.first_name, data.last_name ?? null, data.email.toLowerCase().trim(), data.phone ?? null, id]
    );
    return rows[0];
  },

  async setUserRole(id: string, role: string) {
    const { rows } = await pool.query(
      `UPDATE users SET role = $1, updated_at = NOW() WHERE id = $2 RETURNING id, role`,
      [role, id]
    );
    return rows[0];
  },

  async resetUserPassword(id: string, newPassword: string) {
    const hash = await bcrypt.hash(newPassword, 10);
    await pool.query(
      `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
      [hash, id]
    );
  },

  async deleteUser(id: string, deletedByUserId: string, reason?: string) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Snapshotted BEFORE the delete for deleted_account_log — the users
      // row is gone immediately after, so email/name/role can't be joined
      // back later the way every other audit log in this app does.
      const { rows: users } = await client.query(
        `SELECT id, email, role, TRIM(CONCAT(first_name,' ',COALESCE(last_name,''))) AS name
         FROM users WHERE id = $1 FOR UPDATE`,
        [id]
      );
      const user = users[0];
      if (!user) {
        await client.query("ROLLBACK");
        return null;
      }

      const { rows: ownedSalons } = await client.query(
        `SELECT id FROM salons WHERE owner_id = $1 LIMIT 1`,
        [id]
      );
      if (ownedSalons[0]) {
        await client.query("ROLLBACK");
        return { blocked: "owns_salon", salon_id: ownedSalons[0].id };
      }

      await client.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [id]);
      await client.query(`DELETE FROM otp_verifications WHERE user_id = $1`, [id]);
      await client.query(`DELETE FROM user_identities WHERE user_id = $1`, [id]);
      // email is cleared (not just user_id detached) so the address is
      // immediately reusable for a new staff/user signup — the staff row
      // itself is kept (not deleted) since payroll/commission/review history
      // references staff.id via FK and would otherwise be lost.
      await client.query(`UPDATE staff SET user_id = NULL, email = NULL, updated_at = NOW() WHERE user_id = $1`, [id]);
      await client.query(`UPDATE support_tickets SET user_id = NULL, updated_at = NOW() WHERE user_id = $1`, [id]);

      const { rows } = await client.query(
        `DELETE FROM users WHERE id = $1 AND role != 'super_admin' RETURNING id`,
        [id]
      );

      if (rows[0]) {
        await client.query(
          `INSERT INTO deleted_account_log (account_type, account_id, account_email, account_name, account_role, deleted_by, reason)
           VALUES ('user', $1, $2, $3, $4, $5, $6)`,
          [id, user.email, user.name, user.role, deletedByUserId, reason ?? null]
        );
      }

      await client.query("COMMIT");
      return rows[0] ?? null;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  // ── DELETE ACCOUNT HISTORY ────────────────────────────────────────────────────

  async getDeletedAccountHistory(opts: { search?: string; accountType?: string; limit: number; offset: number }) {
    const { search, accountType, limit, offset } = opts;
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (accountType) {
      params.push(accountType);
      conditions.push(`dal.account_type = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`(dal.account_email ILIKE $${params.length} OR dal.account_name ILIKE $${params.length})`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const { rows: countRows } = await pool.query(
      `SELECT COUNT(*)::int AS total FROM deleted_account_log dal ${where}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(`
      SELECT
        dal.id, dal.account_type, dal.account_id, dal.account_email, dal.account_name,
        dal.account_role, dal.reason, dal.created_at,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS deleted_by_name,
        u.email AS deleted_by_email
      FROM deleted_account_log dal
      LEFT JOIN users u ON u.id = dal.deleted_by
      ${where}
      ORDER BY dal.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    return { items: rows, total: countRows[0]?.total ?? 0 };
  },

  // ── PAYMENTS ──────────────────────────────────────────────────────────────────

  // ── SALON DELETION ────────────────────────────────────────────────────────────────────────────────────────────────────────
  // A salon with transaction history (sales, payments, invoices, appointments, purchases, payroll, paid subscriptions...) is NEVER purged:
  // financial and historical records must survive. It is archived instead (soft delete): deactivated, its owner and staff logins switched
  // off and signed out, and hidden from the normal Salons lists (Super Admin can still open the Deleted view and restore it). Only a salon
  // with no such history — an empty or test salon — is permanently deleted. No foreign key is dropped or loosened for either path.

  /** What deleting this salon would do, so the confirmation can say so before anything happens. null = no such salon. */
  async getSalonDeletionPreview(id: string) {
    await ensureSalonDeletionColumns();
    const { rows } = await pool.query(
      `SELECT id, COALESCE(business_name, slug, 'Unnamed') AS name, deleted_at,
              EXISTS (SELECT 1 FROM subscriptions s WHERE s.salon_id = salons.id AND s.status IN ('active', 'authenticated')
                        AND s.razorpay_subscription_id IS NOT NULL AND COALESCE(s.cancel_at_period_end, false) = false) AS subscription_active
         FROM salons WHERE id = $1`,
      [id]
    );
    if (!rows[0]) return null;
    const history = await salonTransactionHistory(pool, id);
    return {
      id: rows[0].id as string,
      name: rows[0].name as string,
      already_deleted: rows[0].deleted_at !== null,
      mode: (history.total > 0 ? "archive" : "permanent") as "archive" | "permanent",
      history: history.counts,
      history_total: history.total,
      subscription_active: rows[0].subscription_active === true,
    };
  },

  /** Deletes the salon the safe way: archives it when it has history, permanently deletes it only when it has none. null = no such salon. */
  async deleteSalon(id: string, deletedByUserId: string, reason?: string) {
    await ensureSalonDeletionColumns();
    const preview = await this.getSalonDeletionPreview(id);
    if (!preview) return null;
    // Product decision: Delete removes the salon and ALL its data permanently, history included (nothing is archived).
    const purged = await this.purgeSalonAccount(id, deletedByUserId, reason, true);
    return purged && purged !== "has_history" ? { mode: "deleted" as const, subscription_active: preview.subscription_active } : null;
  },

  async archiveSalon(id: string, deletedByUserId: string, reason?: string) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: salons } = await client.query(
        `SELECT id, owner_id, deleted_at, COALESCE(business_name, slug, 'Unnamed') AS name FROM salons WHERE id = $1 FOR UPDATE`,
        [id]
      );
      if (!salons[0]) { await client.query("ROLLBACK"); return null; }
      const ownerId = salons[0].owner_id;

      // Logins that exist only for this salon: staff/admin logins with no staff row at another salon, and the owner when they own no
      // other live salon. A shared login keeps working. Only active ones are switched off, and their ids are remembered so a restore
      // switches back on exactly those (not a login somebody had deliberately disabled).
      const { rows: staffLogins } = await client.query(
        `SELECT DISTINCT u.id FROM users u JOIN staff s ON s.user_id = u.id
          WHERE s.salon_id = $1 AND u.role IN ('staff', 'admin') AND u.is_active IS NOT FALSE AND u.id IS DISTINCT FROM $2
            AND NOT EXISTS (SELECT 1 FROM staff s2 WHERE s2.user_id = u.id AND s2.salon_id <> $1)
            AND NOT EXISTS (SELECT 1 FROM salons o WHERE o.owner_id = u.id AND o.id <> $1 AND o.deleted_at IS NULL)`,
        [id, ownerId]
      );
      const loginIds: string[] = staffLogins.map((r: { id: string }) => r.id);
      let ownerEmail: string | null = null;
      if (ownerId) {
        const { rows: o } = await client.query(`SELECT email, is_active, role FROM users WHERE id = $1`, [ownerId]);
        ownerEmail = o[0]?.email ?? null;
        const { rows: other } = await client.query(`SELECT 1 FROM salons WHERE owner_id = $1 AND id <> $2 AND deleted_at IS NULL LIMIT 1`, [ownerId, id]);
        if (o[0] && o[0].role !== "super_admin" && o[0].is_active !== false && !other[0]) loginIds.push(ownerId);
      }
      if (loginIds.length > 0) {
        await client.query(`UPDATE users SET is_active = false, updated_at = NOW() WHERE id = ANY($1::uuid[]) AND role <> 'super_admin'`, [loginIds]);
        await client.query(`DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])`, [loginIds]);   // signed out everywhere
      }
      await client.query(
        `UPDATE salons SET is_active = false, deleted_at = NOW(), deleted_by = $2, deletion_reason = $3, deleted_user_ids = $4::uuid[], updated_at = NOW() WHERE id = $1`,
        [id, deletedByUserId, reason ?? null, loginIds]
      );
      await client.query(
        `INSERT INTO deleted_account_log (account_type, account_id, account_email, account_name, account_role, deleted_by, reason)
         VALUES ('salon', $1, $2, $3, 'salon_owner', $4, $5)`,
        [id, ownerEmail, salons[0].name, deletedByUserId, `Archived — history kept${reason ? ` — ${reason}` : ""}`]
      );
      const { rows: sub } = await client.query(
        `SELECT 1 FROM subscriptions WHERE salon_id = $1 AND status IN ('active', 'authenticated') AND razorpay_subscription_id IS NOT NULL
            AND COALESCE(cancel_at_period_end, false) = false LIMIT 1`,
        [id]
      );
      await client.query("COMMIT");
      return { mode: "archived" as const, subscription_active: sub.length > 0 };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  /** Brings an archived salon back: live again, and the logins that were switched off by the archive are switched back on. */
  async restoreSalon(id: string) {
    await ensureSalonDeletionColumns();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(`SELECT id, deleted_at, deleted_user_ids FROM salons WHERE id = $1 FOR UPDATE`, [id]);
      if (!rows[0]) { await client.query("ROLLBACK"); return null; }
      if (rows[0].deleted_at === null) { await client.query("ROLLBACK"); return { restored: false }; }
      const ids: string[] = rows[0].deleted_user_ids ?? [];
      if (ids.length > 0) await client.query(`UPDATE users SET is_active = true, updated_at = NOW() WHERE id = ANY($1::uuid[])`, [ids]);
      await client.query(
        `UPDATE salons SET is_active = true, deleted_at = NULL, deleted_by = NULL, deletion_reason = NULL, deleted_user_ids = NULL, updated_at = NOW() WHERE id = $1`,
        [id]
      );
      await client.query("COMMIT");
      return { restored: true };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  /** Permanent deletion of a salon with NO transaction history. Returns "has_history" (and deletes nothing) if history exists. */
  async purgeSalonAccount(id: string, deletedByUserId: string, reason?: string, allowHistory = false): Promise<{ id: string } | null | "has_history"> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Snapshotted BEFORE purgeSalon/the owner delete for
      // deleted_account_log, same reasoning as deleteUser above.
      // Locks only `salons` — FOR UPDATE can't be applied across a LEFT JOIN
      // (Postgres rejects locking the nullable side of an outer join), so
      // the owner's email is fetched separately below instead of joined in.
      const { rows: salons } = await client.query(
        `SELECT id, owner_id, COALESCE(business_name, slug, 'Unnamed') AS name
         FROM salons WHERE id = $1 FOR UPDATE`,
        [id]
      );
      if (!salons[0]) {
        await client.query("ROLLBACK");
        return null;
      }
      const ownerId = salons[0].owner_id;

      // Last line of defence, inside the transaction and just before anything is deleted: history means this must be an archive, not a purge.
      if (!allowHistory && (await salonTransactionHistory(client, id)).total > 0) {
        await client.query("ROLLBACK");
        return "has_history";
      }

      // Fetched separately (not joined into the locked SELECT above — see
      // that query's comment) BEFORE the owner's user row is possibly
      // deleted below, so deleted_account_log still gets an email.
      let ownerEmail: string | null = null;
      if (ownerId) {
        const { rows: ownerRows } = await client.query(`SELECT email FROM users WHERE id = $1`, [ownerId]);
        ownerEmail = ownerRows[0]?.email ?? null;
      }

      // The salon's staff LOGINS, found BEFORE the purge: users has no usable
      // salon link (users.salon_id is empty for everyone), the only link is
      // staff.user_id, and purgeSalon deletes the staff rows. Without this
      // the staff users rows (and their emails) outlived the salon. Only
      // plain staff/admin logins qualify, and only if they have no staff row
      // at any OTHER salon and don't own another salon — a shared login must
      // survive. The owner is handled separately below.
      const { rows: staffLogins } = await client.query(
        `SELECT DISTINCT u.id, u.email, u.role,
                TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS name
         FROM users u
         JOIN staff s ON s.user_id = u.id
         WHERE s.salon_id = $1
           AND u.role IN ('staff', 'admin')
           AND u.id IS DISTINCT FROM $2
           AND NOT EXISTS (SELECT 1 FROM staff s2 WHERE s2.user_id = u.id AND s2.salon_id <> $1)
           AND NOT EXISTS (SELECT 1 FROM salons o WHERE o.owner_id = u.id AND o.id <> $1)`,
        [id, ownerId]
      );

      // Deletes every row scoped to this salon, including tables with no FK
      // to salons (appointments, sales, bundles, etc.) that ON DELETE CASCADE
      // never reaches on its own — see purgeSalon's own comment for the full
      // list and why each one needs an explicit delete.
      const deleted = await purgeSalon(client, id);

      // Staff logins — same cleanup deleteUser does for one account, applied
      // to each (staff rows are already gone via purgeSalon, so no staff.user_id
      // to detach). Each gets its own deleted_account_log line.
      if (staffLogins.length > 0) {
        const staffIds = staffLogins.map((u: { id: string }) => u.id);
        await client.query(`DELETE FROM refresh_tokens WHERE user_id = ANY($1::uuid[])`, [staffIds]);
        await client.query(`DELETE FROM otp_verifications WHERE user_id = ANY($1::uuid[])`, [staffIds]);
        await client.query(`DELETE FROM user_identities WHERE user_id = ANY($1::uuid[])`, [staffIds]);
        await client.query(`UPDATE support_tickets SET user_id = NULL, updated_at = NOW() WHERE user_id = ANY($1::uuid[])`, [staffIds]);
        const { rows: removed } = await client.query(
          `DELETE FROM users WHERE id = ANY($1::uuid[]) AND role IN ('staff', 'admin') RETURNING id`,
          [staffIds]
        );
        const removedIds = new Set(removed.map((r: { id: string }) => r.id));
        for (const u of staffLogins) {
          if (!removedIds.has(u.id)) continue;
          await client.query(
            `INSERT INTO deleted_account_log (account_type, account_id, account_email, account_name, account_role, deleted_by, reason)
             VALUES ('user', $1, $2, $3, $4, $5, $6)`,
            [u.id, u.email, u.name, u.role, deletedByUserId, `Deleted with salon "${salons[0].name}"${reason ? ` — ${reason}` : ""}`]
          );
        }
      }

      // "Delete the salon" means every account related to it, not just the
      // business data — an ownerless (salon_id-less) user row left behind
      // would look like the deletion only half-worked. Skip this if the
      // owner still owns another salon (multi-salon owners keep their login).
      if (ownerId) {
        const { rows: stillOwns } = await client.query(
          `SELECT id FROM salons WHERE owner_id = $1 LIMIT 1`,
          [ownerId]
        );
        if (!stillOwns[0]) {
          await client.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [ownerId]);
          await client.query(`DELETE FROM otp_verifications WHERE user_id = $1`, [ownerId]);
          await client.query(`DELETE FROM user_identities WHERE user_id = $1`, [ownerId]);
          // See deleteUser's identical staff update above: email must be
          // cleared here too, not just user_id, or the owner's email stays
          // stuck on an orphaned staff row at whatever other salon it's at.
          await client.query(`UPDATE staff SET user_id = NULL, email = NULL, updated_at = NOW() WHERE user_id = $1`, [ownerId]);
          await client.query(`UPDATE support_tickets SET user_id = NULL, updated_at = NOW() WHERE user_id = $1`, [ownerId]);
          await client.query(`DELETE FROM users WHERE id = $1 AND role != 'super_admin'`, [ownerId]);
        }
      }

      await client.query(
        `INSERT INTO deleted_account_log (account_type, account_id, account_email, account_name, account_role, deleted_by, reason)
         VALUES ('salon', $1, $2, $3, 'salon_owner', $4, $5)`,
        [id, ownerEmail, salons[0].name, deletedByUserId, reason ?? null]
      );

      await client.query("COMMIT");
      return deleted;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  // ── BRANCH OWNER SALON ASSIGNMENT ────────────────────────────────────────────

  async getUserById(id: string) {
    const { rows } = await pool.query(
      `SELECT id, first_name, last_name, email, role FROM users WHERE id = $1 LIMIT 1`,
      [id]
    );
    return rows[0] || null;
  },

  async getBranchOwnerSalons(branchOwnerId: string) {
    const { rows } = await pool.query(`
      SELECT
        s.id,
        COALESCE(s.business_name, s.slug, 'Unnamed')                                    AS name,
        u.email                                                                           AS owner_email,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,'')))                         AS owner_name,
        CASE WHEN s.is_active THEN 'active' ELSE 'inactive' END                         AS status,
        bos.created_at                                                                    AS assigned_at
      FROM branch_owner_salons bos
      JOIN salons s ON s.id = bos.salon_id
      LEFT JOIN users u ON u.id = s.owner_id
      WHERE bos.branch_owner_id = $1
      ORDER BY s.created_at DESC
    `, [branchOwnerId]);
    return rows;
  },

  // Full-replace semantics: assignment set becomes exactly salonIds.
  async replaceBranchOwnerSalons(branchOwnerId: string, salonIds: string[], assignedBy: string) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM branch_owner_salons WHERE branch_owner_id = $1`, [branchOwnerId]);
      for (const salonId of salonIds) {
        await client.query(
          `INSERT INTO branch_owner_salons (branch_owner_id, salon_id, assigned_by)
           VALUES ($1, $2, $3)
           ON CONFLICT (branch_owner_id, salon_id) DO NOTHING`,
          [branchOwnerId, salonId, assignedBy]
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  async unassignSalon(branchOwnerId: string, salonId: string) {
    await pool.query(
      `DELETE FROM branch_owner_salons WHERE branch_owner_id = $1 AND salon_id = $2`,
      [branchOwnerId, salonId]
    );
  },

  async clearSalonData(id: string, clearedByUserId: string, reason?: string) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // FOR UPDATE guards against a concurrent request racing this same
      // salon (e.g. double-click on "Clear All Data"). Name snapshotted for
      // salon_cleanup_log so History still reads correctly even if the
      // salon is later renamed or deleted outright.
      const { rows: salons } = await client.query(
        `SELECT id, COALESCE(business_name, slug, 'Unnamed') AS name FROM salons WHERE id = $1 FOR UPDATE`,
        [id]
      );
      if (!salons[0]) {
        await client.query("ROLLBACK");
        return false;
      }
      const cleared = await clearSalonDataRows(client, id);

      await client.query(
        `INSERT INTO salon_cleanup_log (salon_id, salon_name, cleared_by, reason)
         VALUES ($1, $2, $3, $4)`,
        [id, salons[0].name, clearedByUserId, reason ?? null]
      );

      await client.query("COMMIT");
      return cleared;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  },

  // ── SALON CLEANUP HISTORY ─────────────────────────────────────────────────────

  async getSalonCleanupHistory(opts: { search?: string; limit: number; offset: number }) {
    const { search, limit, offset } = opts;
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (search) {
      params.push(`%${search}%`);
      conditions.push(`scl.salon_name ILIKE $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const { rows: countRows } = await pool.query(
      `SELECT COUNT(*)::int AS total FROM salon_cleanup_log scl ${where}`,
      params
    );

    params.push(limit, offset);
    const { rows } = await pool.query(`
      SELECT
        scl.id, scl.salon_id, scl.salon_name, scl.reason, scl.created_at,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,''))) AS cleared_by_name,
        u.email AS cleared_by_email,
        owner.email AS salon_owner_email
      FROM salon_cleanup_log scl
      LEFT JOIN users u ON u.id = scl.cleared_by
      LEFT JOIN salons s ON s.id = scl.salon_id
      LEFT JOIN users owner ON owner.id = s.owner_id
      ${where}
      ORDER BY scl.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    return { items: rows, total: countRows[0]?.total ?? 0 };
  },

  // ── PAYMENTS ──────────────────────────────────────────────────────────────────

  async getAllPayments(statusFilter?: string) {
    const { rows } = await netPool.query(`
      SELECT
        p.id,
        COALESCE(s.business_name, s.slug, 'Unknown') AS salon_name,
        s.id                                           AS salon_id,
        p.net_amount                                   AS amount,
        p.status,
        p.payment_method,
        p.created_at
      FROM payments p
      LEFT JOIN salons s ON s.id = p.salon_id
      WHERE ($1::text IS NULL OR p.status = $1)
      ORDER BY p.created_at DESC
      LIMIT 500
    `, [statusFilter || null]);
    return rows;
  },

};
