import { ledgerReason } from "../inventory/stock-ledger.write";
import { randomUUID } from "crypto";
import { safeQuery } from "../../config/database";
// Money read for display has refunds already taken off — see refunds.netPool.ts.
import pool from "../refunds/refunds.netPool";
import { walletRevenueRows } from "../ewallet/ewallet.collections";
import { lowStockThresholdSql } from "../inventory/low-stock.sql";

// A branch owner's salons can sit in different timezones, so every "local day"
// below is taken in the timezone of the salon the row belongs to. Pass the SQL
// expression for that row's salon id.
const salonTz = (salonIdExpr: string) =>
  `COALESCE((SELECT NULLIF(z.timezone, '') FROM salons z WHERE z.id = ${salonIdExpr}), 'Asia/Kolkata')`;

// Mirrors salon-dashboard.repository.ts's revenue_events exactly (see the long
// comments there): an appointment-linked sale counts what was actually collected
// on it (payments.paid_amount), a walk-in sale counts its rounded total, an open
// partial deposit with no completed sale yet counts as collected — all dated by
// the appointment's scheduled visit (sale/payment creation only as a fallback).
// Expects a `my_salons(salon_id)` CTE in scope.
const revenueEventsCtes = async () => `
      sales_rows AS (
        SELECT s.salon_id, COALESCE(a.scheduled_at, s.created_at) AS event_at,
          CASE
            WHEN s.appointment_id IS NOT NULL THEN COALESCE(pay.paid_from_payments, 0)
            ELSE ROUND(s.total_amount)
          END AS amount
        FROM sales s
        LEFT JOIN appointments a ON a.id = s.appointment_id
        LEFT JOIN LATERAL (
          SELECT COALESCE(SUM(p.paid_amount) FILTER (WHERE p.status IN ('completed', 'partial')), 0) AS paid_from_payments
          FROM payments p
          WHERE p.appointment_id = s.appointment_id
        ) pay ON s.appointment_id IS NOT NULL
        WHERE s.salon_id IN (SELECT salon_id FROM my_salons)
          AND s.status = 'completed'
          AND (a.id IS NULL OR (a.status IN ('paid', 'partial') AND a.deleted_at IS NULL))
      ),
      open_partial_rows AS (
        SELECT p.salon_id, COALESCE(a.scheduled_at, p.created_at) AS event_at, p.paid_amount AS amount
        FROM payments p
        JOIN appointments a ON a.id = p.appointment_id
        WHERE p.salon_id IN (SELECT salon_id FROM my_salons)
          AND p.status = 'partial'
          AND a.deleted_at IS NULL
          AND a.status NOT IN ('cancelled', 'no-show')
          AND NOT EXISTS (
            SELECT 1 FROM sales s2 WHERE s2.appointment_id = p.appointment_id AND s2.status = 'completed'
          )
      ),
      revenue_events AS (
        SELECT salon_id, event_at, amount FROM sales_rows
        UNION ALL
        SELECT salon_id, event_at, amount FROM open_partial_rows
        UNION ALL
        SELECT salon_id, event_at, amount FROM (${await walletRevenueRows("IN (SELECT salon_id FROM my_salons)")}) wr
      )`;

export const branchOwnerRepository = {

  // Per-salon breakdown for the "My Salons" table — same revenue convention
  // (completed sale, or an open partial deposit with no completed sale yet)
  // as getSummary() in salon-dashboard.repository.ts and the aggregate
  // version of this query in getDashboardStats() above, just grouped by
  // salon here instead of summed across all of them.
  async getMySalons(branchOwnerId: string) {
    const { rows } = await pool.query(`
      SELECT
        s.id,
        s.owner_id,
        COALESCE(s.business_name, s.slug, 'Unnamed')                                    AS name,
        s.city                                                                           AS location,
        u.email                                                                           AS owner_email,
        TRIM(CONCAT(u.first_name,' ',COALESCE(u.last_name,'')))                         AS owner_name,
        CASE WHEN s.is_active THEN 'active' ELSE 'inactive' END                         AS status,
        s.created_at,
        COALESCE(staff_counts.staff_count, 0)                                            AS staff_count,
        COALESCE(client_counts.client_count, 0)                                          AS client_count,
        COALESCE(appt_counts.appointments_today, 0)                                      AS appointments_today,
        COALESCE(revenue.revenue_today, 0)                                               AS revenue_today,
        sub.status                                                                        AS subscription_status,
        sp.name                                                                           AS plan_name,
        COALESCE(sub.trial_end, sub.current_period_end)                                  AS plan_expires_at,
        (
          (sub.status = 'active'   AND (sub.current_period_end IS NULL OR sub.current_period_end > NOW()))
          OR
          (sub.status = 'trialing' AND (sub.trial_end          IS NULL OR sub.trial_end          > NOW()))
        )                                                                                AS has_active_plan
      FROM branch_owner_salons bos
      JOIN salons s ON s.id = bos.salon_id
      LEFT JOIN users u ON u.id = s.owner_id
      -- Authoritative subscription source — same table/
      -- pattern used by subscription.middleware.ts and the super-admin
      -- salons query. billing_subscriptions is the legacy/manual-comp path
      -- and is empty for almost every real account, so a plan/expiry read
      -- from it here was silently stale for real branch-owner accounts.
      LEFT JOIN LATERAL (
        SELECT * FROM subscriptions
        WHERE salon_id = s.id
          AND status NOT IN ('created', 'authenticated')   -- an unfinished Razorpay checkout (created/authenticated) is not a subscription; it must never hide the real one
        ORDER BY created_at DESC
        LIMIT 1
      ) sub ON true
      LEFT JOIN subscription_plans sp ON sp.id = sub.plan_id
      LEFT JOIN (
        SELECT salon_id, COUNT(*)::int AS staff_count
        FROM staff
        WHERE is_active = true
        GROUP BY salon_id
      ) staff_counts ON staff_counts.salon_id = s.id
      LEFT JOIN (
        SELECT salon_id, COUNT(DISTINCT client_id)::int AS client_count
        FROM (
          SELECT salon_id, client_id FROM appointments WHERE client_id IS NOT NULL AND deleted_at IS NULL
          UNION
          SELECT salon_id, client_id FROM sales WHERE client_id IS NOT NULL
        ) visited
        GROUP BY salon_id
      ) client_counts ON client_counts.salon_id = s.id
      LEFT JOIN (
        SELECT salon_id, COUNT(*)::int AS appointments_today
        FROM appointments
        WHERE deleted_at IS NULL AND status NOT IN ('cancelled', 'no-show')
          AND (scheduled_at AT TIME ZONE ${salonTz('salon_id')})::date = (NOW() AT TIME ZONE ${salonTz('salon_id')})::date
        GROUP BY salon_id
      ) appt_counts ON appt_counts.salon_id = s.id
      LEFT JOIN (
        SELECT salon_id, SUM(amount)::numeric AS revenue_today
        FROM (
          SELECT sa.salon_id, ROUND(sa.total_amount) AS amount, sa.created_at AS event_at
          FROM sales sa
          LEFT JOIN appointments a ON a.id = sa.appointment_id
          WHERE sa.status = 'completed'
            AND (a.id IS NULL OR (a.status IN ('paid', 'partial') AND a.deleted_at IS NULL))
          UNION ALL
          SELECT p.salon_id, p.paid_amount AS amount, p.created_at AS event_at
          FROM payments p
          JOIN appointments a ON a.id = p.appointment_id
          WHERE p.status = 'partial'
            AND a.deleted_at IS NULL
            AND a.status NOT IN ('cancelled', 'no-show')
            AND NOT EXISTS (
              SELECT 1 FROM sales s2 WHERE s2.appointment_id = p.appointment_id AND s2.status = 'completed'
            )
          UNION ALL
          SELECT salon_id, amount, event_at FROM (${await walletRevenueRows("IN (SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1)")}) wr
        ) revenue_events
        -- Salon's business day is Asia/Kolkata (IST), not the DB session's
        -- UTC — bare DATE(event_at) = CURRENT_DATE rolled over at UTC
        -- midnight (5:30am IST), so for the first ~5.5 hours of every IST
        -- day this silently read as "yesterday" and reported ₹0/zero counts
        -- for genuinely-today activity. Same fix already applied to
        -- salon-dashboard.repository.ts's own revenue query.
        WHERE (event_at AT TIME ZONE ${salonTz('salon_id')})::date = (NOW() AT TIME ZONE ${salonTz('salon_id')})::date
        GROUP BY salon_id
      ) revenue ON revenue.salon_id = s.id
      WHERE bos.branch_owner_id = $1
      ORDER BY s.created_at DESC
    `, [branchOwnerId]);
    return rows;
  },

  // Read-only Subscription Management feed: one row per salon the branch owner manages, from the AUTHORITATIVE
  // `subscriptions` table (same source/filter as getMySalons — an unfinished checkout is not a subscription), with the
  // plan, active staff count and the salon's payment history (subscription_payments, newest first, capped at 20).
  async getSubscriptionOverview(branchOwnerId: string) {
    const { rows } = await pool.query(`
      SELECT
        s.id AS salon_id,
        COALESCE(s.business_name, s.slug, 'Unnamed') AS salon_name,
        s.logo_url,
        s.city AS location,
        s.is_active AS salon_active,
        COALESCE(sc.staff_count, 0) AS staff_count,
        sub.id AS subscription_id,
        sub.status AS subscription_status,
        COALESCE(sub.is_trial, false) AS is_trial,
        sub.cancel_at_period_end,
        sub.cancelled_at,
        sub.trial_end,
        sub.current_period_start,
        sub.current_period_end,
        sp.name AS plan_name,
        sp.price::float8 AS plan_price,
        sp.billing_cycle,
        sp.max_staff,
        sp.max_branches,
        sp.max_bookings_per_month,
        sp.ai_features_enabled,
        sp.features AS plan_features,
        COALESCE(pay.payments, '[]'::json) AS payments
      FROM branch_owner_salons bos
      JOIN salons s ON s.id = bos.salon_id
      LEFT JOIN LATERAL (
        SELECT * FROM subscriptions
        WHERE salon_id = s.id AND status NOT IN ('created', 'authenticated')
        ORDER BY created_at DESC
        LIMIT 1
      ) sub ON true
      LEFT JOIN subscription_plans sp ON sp.id = sub.plan_id
      LEFT JOIN (
        SELECT salon_id, COUNT(*)::int AS staff_count FROM staff WHERE is_active = true GROUP BY salon_id
      ) sc ON sc.salon_id = s.id
      LEFT JOIN LATERAL (
        SELECT json_agg(x ORDER BY x.paid_at DESC NULLS LAST, x.created_at DESC) AS payments
        FROM (
          SELECT p.id, p.amount::float8 AS amount, p.payment_status, p.payment_method, p.transaction_id,
                 p.billing_period_start, p.billing_period_end, p.paid_at, p.created_at
          FROM subscription_payments p
          JOIN subscriptions ss ON ss.id = p.subscription_id
          WHERE ss.salon_id = s.id
          ORDER BY p.paid_at DESC NULLS LAST, p.created_at DESC
          LIMIT 20
        ) x
      ) pay ON true
      WHERE bos.branch_owner_id = $1
      ORDER BY salon_name ASC`, [branchOwnerId]);
    return rows;
  },

  // All-time booking count and distinct client count for an explicit set of
  // salons — the dashboard cards' scope is either every assigned salon or the
  // one picked in the salon dropdown, so this takes the ids rather than the
  // branch owner. Same booking/client conventions as getDashboardStats().
  async getScopeTotals(salonIds: string[]) {
    if (salonIds.length === 0) return { total_bookings: 0, total_clients: 0 };
    const { rows } = await pool.query<{ total_bookings: number; total_clients: number }>(`
      SELECT
        (SELECT COUNT(*) FROM appointments
          WHERE salon_id = ANY($1::uuid[]) AND deleted_at IS NULL
            AND status NOT IN ('cancelled', 'no-show'))::int AS total_bookings,
        (SELECT COUNT(DISTINCT c.id)
          FROM clients c
          INNER JOIN (
            SELECT client_id FROM appointments
              WHERE salon_id = ANY($1::uuid[]) AND client_id IS NOT NULL AND deleted_at IS NULL
            UNION
            SELECT client_id FROM sales
              WHERE salon_id = ANY($1::uuid[]) AND client_id IS NOT NULL
          ) visited ON visited.client_id = c.id
          WHERE c.is_active = true)::int AS total_clients
    `, [salonIds]);
    return rows[0] ?? { total_bookings: 0, total_clients: 0 };
  },

  // Cross-salon dashboard stats — one query per metric, each scoped to every
  // salon assigned to this branch owner via branch_owner_salons, rather than
  // fanning out N queries (one per salon) like getFinanceOverview does. The
  // dashboard only needs the totals, not a per-salon breakdown, so a single
  // aggregate query per metric is both simpler and cheaper.
  async getDashboardStats(branchOwnerId: string) {
    const [salonCounts, revenueAndBookings, staffCount, clientCount, newClientsToday, activeSubs] = await Promise.all([
      pool.query<{ total_salons: string; active_salons: string; inactive_salons: string }>(`
        SELECT
          COUNT(*)::int                                        AS total_salons,
          COUNT(*) FILTER (WHERE s.is_active)::int              AS active_salons,
          COUNT(*) FILTER (WHERE NOT s.is_active)::int          AS inactive_salons
        FROM branch_owner_salons bos
        JOIN salons s ON s.id = bos.salon_id
        WHERE bos.branch_owner_id = $1
      `, [branchOwnerId]),

      // Revenue/bookings follow the same "completed sale, or an open partial
      // deposit with no completed sale yet" convention as the single-salon
      // dashboard's getSummary() (salon-dashboard.repository.ts), just summed
      // across every assigned salon instead of scoped to one.
      pool.query<{
        total_revenue: string; revenue_today: string;
        total_bookings: string; bookings_today: string;
      }>(`
        WITH my_salons AS (
          SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1
        ),
        sales_rows AS (
          SELECT s.salon_id, s.created_at AS event_at, ROUND(s.total_amount) AS amount
          FROM sales s
          LEFT JOIN appointments a ON a.id = s.appointment_id
          WHERE s.salon_id IN (SELECT salon_id FROM my_salons)
            AND s.status = 'completed'
            AND (a.id IS NULL OR (a.status IN ('paid', 'partial') AND a.deleted_at IS NULL))
        ),
        open_partial_rows AS (
          SELECT p.salon_id, p.created_at AS event_at, p.paid_amount AS amount
          FROM payments p
          JOIN appointments a ON a.id = p.appointment_id
          WHERE p.salon_id IN (SELECT salon_id FROM my_salons)
            AND p.status = 'partial'
            AND a.deleted_at IS NULL
            AND a.status NOT IN ('cancelled', 'no-show')
            AND NOT EXISTS (
              SELECT 1 FROM sales s2 WHERE s2.appointment_id = p.appointment_id AND s2.status = 'completed'
            )
        ),
        revenue_events AS (
          SELECT salon_id, event_at, amount FROM sales_rows
          UNION ALL
          SELECT salon_id, event_at, amount FROM open_partial_rows
          UNION ALL
          SELECT salon_id, event_at, amount FROM (${await walletRevenueRows("IN (SELECT salon_id FROM my_salons)")}) wr
        )
        SELECT
          COALESCE((SELECT SUM(amount) FROM revenue_events), 0)::numeric AS total_revenue,
          -- IST-aware "today" (see getMySalons' own revenue subquery above
          -- for the full explanation) — bare DATE(event_at) = CURRENT_DATE
          -- rolled over at UTC midnight (5:30am IST), silently zeroing this
          -- KPI for the first ~5.5 hours of every IST day.
          COALESCE((SELECT SUM(amount) FROM revenue_events
            WHERE (event_at AT TIME ZONE ${salonTz('salon_id')})::date = (NOW() AT TIME ZONE ${salonTz('salon_id')})::date
          ), 0)::numeric AS revenue_today,
          (SELECT COUNT(*) FROM appointments
            WHERE salon_id IN (SELECT salon_id FROM my_salons)
              AND deleted_at IS NULL AND status NOT IN ('cancelled', 'no-show'))::int AS total_bookings,
          (SELECT COUNT(*) FROM appointments
            WHERE salon_id IN (SELECT salon_id FROM my_salons)
              AND deleted_at IS NULL AND status NOT IN ('cancelled', 'no-show')
              AND (scheduled_at AT TIME ZONE ${salonTz('salon_id')})::date = (NOW() AT TIME ZONE ${salonTz('salon_id')})::date)::int AS bookings_today
      `, [branchOwnerId]),

      pool.query<{ total_staff: string }>(`
        SELECT COUNT(*)::int AS total_staff
        FROM staff st
        JOIN branch_owner_salons bos ON bos.salon_id = st.salon_id
        WHERE bos.branch_owner_id = $1 AND st.is_active = true
      `, [branchOwnerId]),

      // Clients table has no salon_id — a client "belongs" to a salon only
      // via having an appointment/sale there, same join getSummary() uses.
      pool.query<{ total_clients: string }>(`
        SELECT COUNT(DISTINCT c.id)::int AS total_clients
        FROM clients c
        INNER JOIN (
          SELECT client_id FROM appointments
            WHERE salon_id IN (SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1)
              AND client_id IS NOT NULL AND deleted_at IS NULL
          UNION
          SELECT client_id FROM sales
            WHERE salon_id IN (SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1)
              AND client_id IS NOT NULL
        ) visited ON visited.client_id = c.id
        WHERE c.is_active = true
      `, [branchOwnerId]),

      pool.query<{ new_clients_today: string }>(`
        SELECT COUNT(*)::int AS new_clients_today
        FROM clients c
        WHERE c.is_active = true
          AND EXISTS (
            SELECT 1 FROM appointments a
            WHERE a.client_id = c.id
              AND a.salon_id IN (SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1)
              AND (c.created_at AT TIME ZONE ${salonTz('a.salon_id')})::date = (NOW() AT TIME ZONE ${salonTz('a.salon_id')})::date
          )
      `, [branchOwnerId]),

      // Same authoritative `subscriptions` source as getMySalons() above —
      // billing_subscriptions is the legacy/empty table.
      pool.query<{ active_subscriptions: string }>(`
        SELECT COUNT(DISTINCT bos.salon_id)::int AS active_subscriptions
        FROM branch_owner_salons bos
        JOIN LATERAL (
          SELECT * FROM subscriptions
          WHERE salon_id = bos.salon_id
            AND status NOT IN ('created', 'authenticated')   -- an unfinished Razorpay checkout (created/authenticated) is not a subscription; it must never hide the real one
          ORDER BY created_at DESC
          LIMIT 1
        ) sub ON true
        WHERE bos.branch_owner_id = $1
          AND (
            (sub.status = 'active'   AND (sub.current_period_end IS NULL OR sub.current_period_end > NOW()))
            OR
            (sub.status = 'trialing' AND (sub.trial_end          IS NULL OR sub.trial_end          > NOW()))
          )
      `, [branchOwnerId]),
    ]);

    return {
      total_salons: salonCounts.rows[0]?.total_salons ?? 0,
      active_salons: salonCounts.rows[0]?.active_salons ?? 0,
      inactive_salons: salonCounts.rows[0]?.inactive_salons ?? 0,
      total_staff: staffCount.rows[0]?.total_staff ?? 0,
      total_clients: clientCount.rows[0]?.total_clients ?? 0,
      total_revenue: Number(revenueAndBookings.rows[0]?.total_revenue ?? 0),
      total_bookings: revenueAndBookings.rows[0]?.total_bookings ?? 0,
      bookings_today: revenueAndBookings.rows[0]?.bookings_today ?? 0,
      revenue_today: Number(revenueAndBookings.rows[0]?.revenue_today ?? 0),
      new_clients_today: newClientsToday.rows[0]?.new_clients_today ?? 0,
      active_subscriptions: activeSubs.rows[0]?.active_subscriptions ?? 0,
    };
  },

  // Bucketed revenue for the dashboard's trend chart — the SAME revenue_events
  // definition as the salon dashboard (salon-dashboard.repository.ts getSummary:
  // money actually collected on a bill, dated by the visit, in IST), so the bars
  // add up to what each salon sees. Just bucketed by day/week/month over a
  // trailing window instead of summed into one total. generate_series fills
  // in empty buckets so the chart doesn't skip gaps. Also returns the sum of
  // the immediately preceding window of the same length, so the frontend can
  // show a genuine period-over-period comparison rather than a fabricated one.
  // salonId narrows the trend to one specific salon (still validated as
  // actually belonging to this branch owner via the same
  // branch_owner_salons join, not trusted from the caller directly) —
  // omitted/undefined keeps the existing "across every assigned salon"
  // behavior. $3 is bound in both queries below even when unused so the
  // parameterized query always has a stable shape.
  async getRevenueTrend(branchOwnerId: string, period: "daily" | "weekly" | "monthly" = "daily", salonId?: string) {
    const bucketUnit = period === "daily" ? "day" : period === "weekly" ? "week" : "month";
    const bucketCount = period === "daily" ? 14 : period === "weekly" ? 12 : 12;

    const { rows } = await pool.query<{ bucket: string; revenue: string }>(`
      WITH my_salons AS (
        SELECT salon_id FROM branch_owner_salons
        WHERE branch_owner_id = $1 AND ($3::uuid IS NULL OR salon_id = $3::uuid)
      ),
      ${await revenueEventsCtes()},
      anchor AS (
        SELECT COALESCE(MAX((NOW() AT TIME ZONE COALESCE(NULLIF(z.timezone, ''), 'Asia/Kolkata'))::date), (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS today
        FROM my_salons m JOIN salons z ON z.id = m.salon_id
      ),
      buckets_series AS (
        SELECT generate_series(
          date_trunc('${bucketUnit}', (SELECT today FROM anchor)) - (($2::int - 1) || ' ${bucketUnit}')::interval,
          date_trunc('${bucketUnit}', (SELECT today FROM anchor)),
          ('1 ${bucketUnit}')::interval
        )::date AS bucket
      )
      SELECT
        bs.bucket::text AS bucket,
        COALESCE(SUM(re.amount), 0)::numeric AS revenue
      FROM buckets_series bs
      LEFT JOIN revenue_events re ON date_trunc('${bucketUnit}', (re.event_at AT TIME ZONE ${salonTz('re.salon_id')})::date) = bs.bucket
      GROUP BY bs.bucket
      ORDER BY bs.bucket
    `, [branchOwnerId, bucketCount, salonId ?? null]);

    const points = rows.map((r) => ({ day: r.bucket, revenue: Number(r.revenue) }));

    // Prior-window comparison: sum of the same number of buckets immediately
    // before the window above, computed with the same revenue_events logic.
    const { rows: priorRows } = await pool.query<{ prior_revenue: string }>(`
      WITH my_salons AS (
        SELECT salon_id FROM branch_owner_salons
        WHERE branch_owner_id = $1 AND ($3::uuid IS NULL OR salon_id = $3::uuid)
      ),
      ${await revenueEventsCtes()},
      anchor AS (
        SELECT COALESCE(MAX((NOW() AT TIME ZONE COALESCE(NULLIF(z.timezone, ''), 'Asia/Kolkata'))::date), (NOW() AT TIME ZONE 'Asia/Kolkata')::date) AS today
        FROM my_salons m JOIN salons z ON z.id = m.salon_id
      ),
      window_bounds AS (
        SELECT
          date_trunc('${bucketUnit}', (SELECT today FROM anchor)) - ($2::int || ' ${bucketUnit}')::interval AS prior_start,
          date_trunc('${bucketUnit}', (SELECT today FROM anchor)) - (($2::int - 1) || ' ${bucketUnit}')::interval AS prior_end
      )
      SELECT COALESCE(SUM(re.amount), 0)::numeric AS prior_revenue
      FROM revenue_events re, window_bounds wb
      WHERE (re.event_at AT TIME ZONE ${salonTz('re.salon_id')}) >= wb.prior_start AND (re.event_at AT TIME ZONE ${salonTz('re.salon_id')}) < wb.prior_end
    `, [branchOwnerId, bucketCount, salonId ?? null]);

    return { points, priorPeriodRevenue: Number(priorRows[0]?.prior_revenue ?? 0) };
  },

  // Cross-salon "Needs Attention" metrics — each one is a real, independently
  // queryable signal (no fabricated proxies). Unpaid invoices reuses the same
  // due_amount>0 convention as the Payment Collection Report; pending bookings
  // maps to appointments.status='booked' (there's no separate "unconfirmed"
  // state in the enum); staff requests maps to pending staff_leaves rows,
  // since that's the only staff-initiated "request" concept in this schema.
  async getAttentionMetrics(branchOwnerId: string) {
    const [unpaid, pendingBookings, staffRequests] = await Promise.all([
      pool.query<{ unpaid_count: string; unpaid_amount: string }>(`
        WITH my_salons AS (
          SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1
        ),
        latest_payment AS (
          SELECT DISTINCT ON (a.id)
            a.id AS appointment_id, p.due_amount
          FROM appointments a
          JOIN payments p ON p.appointment_id = a.id AND p.status <> 'refunded'
          WHERE a.salon_id IN (SELECT salon_id FROM my_salons)
            AND a.deleted_at IS NULL
          ORDER BY a.id, p.created_at DESC, (p.status = 'completed') DESC, p.due_amount ASC
        )
        SELECT
          COUNT(*) FILTER (WHERE due_amount > 0.5)::int AS unpaid_count,
          COALESCE(SUM(due_amount) FILTER (WHERE due_amount > 0.5), 0)::numeric AS unpaid_amount
        FROM latest_payment
      `, [branchOwnerId]),

      pool.query<{ pending_bookings: string }>(`
        SELECT COUNT(*)::int AS pending_bookings
        FROM appointments
        WHERE salon_id IN (SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1)
          AND deleted_at IS NULL
          AND status = 'booked'
      `, [branchOwnerId]),

      pool.query<{ pending_requests: string }>(`
        SELECT COUNT(*)::int AS pending_requests
        FROM staff_leaves sl
        JOIN staff st ON st.id = sl.staff_id
        WHERE st.salon_id IN (SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1)
          AND sl.status = 'pending'
      `, [branchOwnerId]),
    ]);

    return {
      unpaid_invoices_count: unpaid.rows[0]?.unpaid_count ?? 0,
      unpaid_invoices_amount: Number(unpaid.rows[0]?.unpaid_amount ?? 0),
      pending_bookings: pendingBookings.rows[0]?.pending_bookings ?? 0,
      pending_staff_requests: staffRequests.rows[0]?.pending_requests ?? 0,
    };
  },

  // limit is optional: the dashboard's "recent payments" preview passes a
  // small number, but the Payments page (limit omitted) needs every matching
  // row so its summary cards total correctly instead of silently truncating.
  //
  // branch_owner_salons is checked via EXISTS rather than JOINed directly —
  // a JOIN would multiply a payment's row once per matching assignment row,
  // double-counting it if that salon was ever assigned to this branch owner
  // more than once. Same reasoning for the sales lookup below: it's a
  // LATERAL picking at most one row per payment (the appointment's latest
  // completed sale) instead of a LEFT JOIN, which would multiply the payment
  // row for every completed sale on that appointment.
  async getRecentPayments(branchOwnerId: string, limit?: number, status?: string) {
    const values: any[] = [branchOwnerId];
    let statusClause = "";
    if (status) {
      values.push(status);
      statusClause = `AND p.status = $${values.length}`;
    }
    let limitClause = "";
    if (limit) {
      values.push(limit);
      limitClause = `LIMIT $${values.length}`;
    }
    const { rows } = await pool.query(`
      SELECT
        p.id,
        COALESCE(p.paid_amount, p.net_amount, p.amount, 0)::numeric AS amount,
        p.status, p.payment_method, p.created_at,
        COALESCE(p.paid_at, p.created_at)            AS payment_date,
        s.id                                        AS salon_id,
        COALESCE(NULLIF(s.timezone, ''), 'Asia/Kolkata') AS salon_timezone,
        COALESCE(s.business_name, s.slug, 'Unnamed') AS salon_name,
        sa.invoice_number                            AS invoice_number,
        COALESCE(c.full_name, 'Walk-in Client')      AS client_name,
        c.phone_number                               AS client_phone,
        -- Same priority order reports.repository.ts's appointment_staff_rollup
        -- uses: per-service staff names from the appointment's own services
        -- JSONB (a booking can have several services, each with its own
        -- assigned staff member) first, falling back to the appointment's
        -- single staff_id when services carries none.
        COALESCE(
          NULLIF(staff_rollup.service_staff_names, ''),
          NULLIF(TRIM(CONCAT(COALESCE(st.first_name, ''), ' ', COALESCE(st.last_name, ''))), '')
        ) AS staff_name
      FROM payments p
      JOIN salons s ON s.id = p.salon_id
      LEFT JOIN LATERAL (
        SELECT invoice_number FROM sales
        WHERE sales.appointment_id = p.appointment_id AND sales.status = 'completed'
        ORDER BY sales.created_at DESC
        LIMIT 1
      ) sa ON TRUE
      LEFT JOIN appointments a ON a.id = p.appointment_id
      LEFT JOIN clients c ON c.id = a.client_id
      LEFT JOIN staff st ON st.id = a.staff_id
      LEFT JOIN LATERAL (
        SELECT STRING_AGG(DISTINCT listed.name, ', ' ORDER BY listed.name) AS service_staff_names
        FROM (
          SELECT NULLIF(TRIM(COALESCE(svc.value->>'staff_name', '')), '') AS name
          FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          UNION ALL
          -- extra staff sharing a service are saved as ids only
          SELECT NULLIF(TRIM(CONCAT_WS(' ', person.first_name, person.last_name)), '')
          FROM jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) AS svc(value)
          CROSS JOIN LATERAL jsonb_array_elements_text(
            CASE WHEN jsonb_typeof(svc.value->'co_staff_ids') = 'array'
              THEN svc.value->'co_staff_ids' ELSE '[]'::jsonb END
          ) AS extra(id)
          JOIN staff person ON person.id::text = extra.id
        ) listed
      ) staff_rollup ON TRUE
      WHERE EXISTS (
        SELECT 1 FROM branch_owner_salons bos
        WHERE bos.branch_owner_id = $1 AND bos.salon_id = p.salon_id
      ) ${statusClause}
      ORDER BY COALESCE(p.paid_at, p.created_at) DESC
      ${limitClause}
    `, values);
    return rows;
  },

  async isSalonAssignedToBranchOwner(branchOwnerId: string, salonId: string): Promise<boolean> {
    const { rows } = await pool.query(
      `SELECT 1 FROM branch_owner_salons WHERE branch_owner_id = $1 AND salon_id = $2 LIMIT 1`,
      [branchOwnerId, salonId]
    );
    return rows.length > 0;
  },

  // Lightweight id-only list — for call sites (the "All Branches"
  // notifications aggregate) that only need the salon_id set, not
  // getMySalons()'s full per-salon counts/revenue join.
  async getAssignedSalonIds(branchOwnerId: string): Promise<string[]> {
    const { rows } = await pool.query<{ salon_id: string }>(
      `SELECT salon_id FROM branch_owner_salons WHERE branch_owner_id = $1`,
      [branchOwnerId]
    );
    return rows.map((r) => r.salon_id);
  },

  async isSalonActive(salonId: string): Promise<boolean> {
    const { rows } = await pool.query(`SELECT is_active FROM salons WHERE id = $1`, [salonId]);
    return rows[0]?.is_active === true;
  },

  // Cash counter session totals per assigned salon — same source columns as
  // the single-salon Cash Management Report (reports.repository.ts), summed
  // per salon instead of filtered to one, so a branch owner sees every
  // branch's cash position on one screen.
  // from/to are 'YYYY-MM-DD' strings (inclusive), compared against opened_at
  // in the salon's business timezone (Asia/Kolkata) — same convention
  // cash-management.repository.ts uses for its own same-day counter check,
  // so a session opened late at night IST is bucketed under the correct IST
  // calendar day rather than rolling over at UTC midnight. The date check
  // lives in the JOIN condition, not a WHERE clause, so a salon with zero
  // sessions in the selected range still shows an all-zero row instead of
  // disappearing — filtering cm's columns in WHERE would turn this back
  // into an inner join.
  async getCashManagementBySalon(branchOwnerId: string, from: string | null, to: string | null) {
    const { rows } = await pool.query(`
      SELECT
        s.id                                            AS salon_id,
        COALESCE(s.business_name, s.slug, 'Unnamed')     AS salon_name,
        COALESCE(SUM(cm.opening_balance), 0)             AS total_opening_balance,
        COALESCE(SUM(cm.cash_revenue), 0)                AS total_cash_revenue,
        COALESCE(SUM(cm.cash_expense), 0)                AS total_cash_expense,
        COALESCE(SUM(cm.closing_balance), 0)             AS total_closing_balance,
        COALESCE(SUM(cm.reconciliation_amount), 0)       AS total_reconciliation_amount,
        COUNT(cm.id)::int                                AS total_sessions,
        COUNT(cm.id) FILTER (WHERE cm.status = 'open')::int   AS open_sessions,
        COUNT(cm.id) FILTER (WHERE cm.status = 'closed')::int AS closed_sessions
      FROM branch_owner_salons bos
      JOIN salons s ON s.id = bos.salon_id
      LEFT JOIN cash_management cm
        ON cm.salon_id = s.id
        AND (cm.opened_at AT TIME ZONE COALESCE(NULLIF(s.timezone, ''), 'Asia/Kolkata'))::date BETWEEN COALESCE($2::date, (NOW() AT TIME ZONE COALESCE(NULLIF(s.timezone, ''), 'Asia/Kolkata'))::date) AND COALESCE($3::date, (NOW() AT TIME ZONE COALESCE(NULLIF(s.timezone, ''), 'Asia/Kolkata'))::date)
      WHERE bos.branch_owner_id = $1
      GROUP BY s.id, s.business_name, s.slug
      ORDER BY s.created_at DESC
    `, [branchOwnerId, from, to]);
    return rows;
  },

  // Cross-salon stock transfer: products are salon-scoped, no shared catalog
  // — every product row belongs to exactly one salon, so "transfer" means
  // moving a quantity from one salon's product row to (an equivalent
  // product row in) another salon, not moving a single shared row.

  async listProductsForSalon(salonId: string, search?: string): Promise<{ id: string; name: string; barcode: string | null; amount: number; measure_unit: string }[]> {
    const values: unknown[] = [salonId];
    let where = "salon_id = $1 AND is_active = true";
    if (search && search.trim()) {
      values.push(`%${search.trim()}%`);
      where += ` AND name ILIKE $${values.length}`;
    }
    const { rows } = await pool.query(
      `SELECT id, name, barcode, amount, measure_unit FROM products WHERE ${where} ORDER BY name ASC LIMIT 50`,
      values
    );
    return rows;
  },

  async findProduct(id: string, salonId: string): Promise<{
    id: string; name: string; barcode: string | null; amount: number; measure_unit: string;
    category_id: string | null; supplier_id: string | null; supply_price: number;
    retail_price: number | null; markup_percentage: number | null;
  } | null> {
    const { rows } = await pool.query(
      `SELECT id, name, barcode, amount, measure_unit, category_id, supplier_id, supply_price, retail_price, markup_percentage
       FROM products WHERE id = $1 AND salon_id = $2`,
      [id, salonId]
    );
    return rows[0] ?? null;
  },

  async createProductInSalon(salonId: string, sourceProductId: string, template: {
    name: string; barcode: string | null; measure_unit: string; category_id: string | null;
    supplier_id: string | null; supply_price: number; retail_price: number | null; markup_percentage: number | null;
  }): Promise<{ id: string }> {
    // Category, supplier and brand ids belong to one salon: the destination's record of the same name is linked, or none.
    const sameName = (table: string, column: string) =>
      `(SELECT d.id FROM ${table} d JOIN ${table} s ON LOWER(TRIM(d.name)) = LOWER(TRIM(s.name))
          WHERE s.id = src.${column} AND d.salon_id = $1 LIMIT 1)`;
    const { rows } = await pool.query(
      `INSERT INTO products (salon_id, name, barcode, measure_unit, category_id, supplier_id, brand_id, supply_price, retail_price, markup_percentage,
                             bottle_size, amount, is_active, product_type, tax_type, retail_sales_enabled)
       SELECT $1, $2, $3, $4, ${sameName("service_categories", "category_id")}, ${sameName("suppliers", "supplier_id")}, ${sameName("product_brands", "brand_id")},
              $5, $6, $7, src.bottle_size, 0, true, 'retail', 'no_tax', true
         FROM products src WHERE src.id = $8
       RETURNING id`,
      [salonId, template.name, template.barcode, template.measure_unit, template.supply_price, template.retail_price, template.markup_percentage, sourceProductId]
    );
    return rows[0];
  },

  // Moves the stock AND writes the two Stock Ledger rows in the caller's
  // transaction: a transfer_out (negative quantity) in the source salon's
  // ledger and a transfer_in (positive) in the destination's, each snapshotting
  // that product's balance right after the movement. Product rows are locked
  // FOR UPDATE so the balances can't be read stale. The ledger rows land on
  // each salon's main branch (same lookup purchases.repository.ts uses).
  async executeTransfer(client: any, params: {
    sourceSalonId: string; destSalonId: string; sourceProductId: string; destProductId: string;
    quantity: number; reason: string | null; createdBy: string;
  }): Promise<void> {
    const { sourceSalonId, destSalonId, sourceProductId, destProductId, quantity, reason, createdBy } = params;

    const { rows: srcRows } = await client.query(
      `SELECT COALESCE(amount, 0) AS amount FROM products WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
      [sourceProductId, sourceSalonId]
    );
    const { rows: dstRows } = await client.query(
      `SELECT COALESCE(amount, 0) AS amount FROM products WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
      [destProductId, destSalonId]
    );
    if (!srcRows.length || !dstRows.length) throw new Error("Transfer product not found");

    const sourceBalance = parseFloat(srcRows[0].amount) - quantity;
    const destBalance = parseFloat(dstRows[0].amount) + quantity;
    if (sourceBalance < 0) throw new Error("Insufficient stock at source");

    await client.query(`UPDATE products SET amount = $1, updated_at = NOW() WHERE id = $2`, [sourceBalance, sourceProductId]);
    await client.query(`UPDATE products SET amount = $1, updated_at = NOW() WHERE id = $2`, [destBalance, destProductId]);

    const { rows: nameRows } = await client.query(
      `SELECT id, COALESCE(business_name, slug, 'Unnamed') AS name FROM salons WHERE id = ANY($1::uuid[])`,
      [[sourceSalonId, destSalonId]]
    );
    const nameOf = (id: string) => nameRows.find((r: any) => r.id === id)?.name ?? "Unknown";

    const mainBranchOf = async (salonId: string): Promise<string> => {
      const { rows } = await client.query(
        `SELECT id FROM branches WHERE salon_id = $1 ORDER BY is_main DESC, created_at ASC LIMIT 1`,
        [salonId]
      );
      if (!rows.length) throw new Error("No branch found for salon");
      return rows[0].id;
    };
    // Sequential: both queries share this one transaction client.
    const sourceBranchId = await mainBranchOf(sourceSalonId);
    const destBranchId = await mainBranchOf(destSalonId);

    // Both rows share one transfer_group_id and carry the source/destination
    // branch ids, so the Stock Ledger page can pair them and show
    // "Source → Destination" (same columns the in-salon branch transfer uses).
    const transferGroupId = randomUUID();
    const insertLedger = (salonId: string, branchId: string, productId: string, type: "transfer_in" | "transfer_out",
                          signedQty: number, balanceAfter: number, reference: string) =>
      client.query(
        `INSERT INTO stock_ledger (salon_id, branch_id, product_id, transaction_type, reference, quantity, balance_after, reason, created_by,
                                   transfer_group_id, source_branch_id, destination_branch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [salonId, branchId, productId, type, reference, signedQty, balanceAfter, ledgerReason(type, reason), createdBy,
         transferGroupId, sourceBranchId, destBranchId]
      );

    await insertLedger(sourceSalonId, sourceBranchId, sourceProductId, "transfer_out", -quantity, sourceBalance, `Transfer Out → ${nameOf(destSalonId)}`);
    await insertLedger(destSalonId, destBranchId, destProductId, "transfer_in", quantity, destBalance, `Transfer In ← ${nameOf(sourceSalonId)}`);
  },

  async recordTransfer(branchOwnerId: string, params: {
    source_salon_id: string; dest_salon_id: string; source_product_id: string; dest_product_id: string;
    product_name: string; quantity: number; reason: string | null; status: "pending" | "completed";
  }) {
    const { rows } = await pool.query(
      `INSERT INTO branch_stock_transfers (branch_owner_id, source_salon_id, dest_salon_id, source_product_id, dest_product_id, product_name, quantity, reason, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [branchOwnerId, params.source_salon_id, params.dest_salon_id, params.source_product_id, params.dest_product_id, params.product_name, params.quantity, params.reason, params.status]
    );
    return rows[0];
  },

  async findTransfer(id: string, branchOwnerId: string) {
    const { rows } = await pool.query(
      `SELECT * FROM branch_stock_transfers WHERE id = $1 AND branch_owner_id = $2`,
      [id, branchOwnerId]
    );
    return rows[0] ?? null;
  },

  async setTransferStatus(id: string, status: "completed" | "cancelled") {
    const { rows } = await pool.query(
      `UPDATE branch_stock_transfers SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [status, id]
    );
    return rows[0];
  },

  async listTransfers(branchOwnerId: string, status?: string, salonId?: string) {
    const values: unknown[] = [branchOwnerId];
    let where = "t.branch_owner_id = $1";
    if (status) { values.push(status); where += ` AND t.status = $${values.length}`; }
    // A transfer touches two salons — "belongs to the selected branch"
    // means either side, not just the source (a branch is just as much
    // affected by stock arriving as by stock leaving).
    if (salonId) { values.push(salonId); where += ` AND (t.source_salon_id = $${values.length} OR t.dest_salon_id = $${values.length})`; }
    const { rows } = await pool.query(
      `SELECT
         t.*,
         COALESCE(ss.business_name, ss.slug, 'Unnamed') AS source_salon_name,
         COALESCE(ds.business_name, ds.slug, 'Unnamed') AS dest_salon_name
       FROM branch_stock_transfers t
       JOIN salons ss ON ss.id = t.source_salon_id
       JOIN salons ds ON ds.id = t.dest_salon_id
       WHERE ${where}
       ORDER BY t.created_at DESC
       LIMIT 100`,
      values
    );
    return rows;
  },

  // ── Inventory rollup (KPIs, branch overview, low stock, categories) ──────────

  async getBranchOverview(branchOwnerId: string) {
    const { rows } = await pool.query(
      `SELECT
         s.id AS salon_id,
         COALESCE(s.business_name, s.slug, 'Unnamed') AS salon_name,
         COUNT(p.id)::int AS product_count,
         COALESCE(SUM(p.amount * COALESCE(p.retail_price, p.supply_price, 0)), 0)::numeric AS stock_value
       FROM branch_owner_salons bos
       JOIN salons s ON s.id = bos.salon_id
       LEFT JOIN products p ON p.salon_id = s.id AND p.is_active = true
       WHERE bos.branch_owner_id = $1
       GROUP BY s.id, s.business_name, s.slug
       ORDER BY salon_name ASC`,
      [branchOwnerId]
    );
    return rows;
  },

  async getInventorySummary(branchOwnerId: string, salonId?: string) {
    const values: unknown[] = [branchOwnerId];
    let salonFilter = "";
    if (salonId) { values.push(salonId); salonFilter = ` AND bos.salon_id = $${values.length}`; }
    const { rows } = await pool.query(
      `SELECT
         COUNT(p.id)::int AS total_products,
         COALESCE(SUM(p.amount * COALESCE(p.retail_price, p.supply_price, 0)), 0)::numeric AS total_stock_value,
         COUNT(p.id) FILTER (WHERE p.qty_alert IS NOT NULL AND p.amount <= ${lowStockThresholdSql("p")})::int AS low_stock_count
       FROM branch_owner_salons bos
       JOIN products p ON p.salon_id = bos.salon_id AND p.is_active = true
       WHERE bos.branch_owner_id = $1${salonFilter}`,
      values
    );
    const pendingValues: unknown[] = [branchOwnerId];
    let pendingSalonFilter = "";
    if (salonId) { pendingValues.push(salonId); pendingSalonFilter = ` AND (source_salon_id = $${pendingValues.length} OR dest_salon_id = $${pendingValues.length})`; }
    const { rows: pendingRows } = await pool.query(
      `SELECT COUNT(*)::int AS pending_count FROM branch_stock_transfers WHERE branch_owner_id = $1 AND status = 'pending'${pendingSalonFilter}`,
      pendingValues
    );
    return { ...rows[0], pending_transfers_count: pendingRows[0]?.pending_count ?? 0 };
  },

  // "Most relevant" = out-of-stock ranks above merely-low-on-stock (it's the
  // more urgent condition regardless of when it happened); "latest" breaks
  // ties within each severity by how recently the product's stock last
  // changed (p.updated_at, bumped on every stock mutation — see
  // product-inventory.repository.ts) — an item that just ran out belongs
  // above one that's been sitting at the same low count for weeks. `message`
  // mirrors inventory-alerts.service.ts's buildNotificationCopy() wording so
  // this panel and the real low-stock notifications never disagree.
  async getLowStockAlerts(branchOwnerId: string, salonId?: string) {
    const values: unknown[] = [branchOwnerId];
    let salonFilter = "";
    if (salonId) { values.push(salonId); salonFilter = ` AND bos.salon_id = $${values.length}`; }
    const { rows } = await pool.query(
      `SELECT
         p.id AS product_id, p.name AS product_name, p.amount, p.qty_alert,
         COALESCE(s.business_name, s.slug, 'Unnamed') AS salon_name,
         p.updated_at,
         CASE WHEN p.amount <= 0 THEN 'out_of_stock' ELSE 'low_stock' END AS severity,
         CASE
           WHEN p.amount <= 0 THEN p.name || ' is out of stock (0 remaining).'
           ELSE p.name || ' is low on stock — ' || p.amount || ' left (threshold: ' || ${lowStockThresholdSql("p")} || ').'
         END AS message
       FROM branch_owner_salons bos
       JOIN salons s ON s.id = bos.salon_id
       JOIN products p ON p.salon_id = s.id AND p.is_active = true
       WHERE bos.branch_owner_id = $1 AND p.qty_alert IS NOT NULL AND p.amount <= ${lowStockThresholdSql("p")}${salonFilter}
       ORDER BY (p.amount <= 0) DESC, p.updated_at DESC, p.amount ASC
       LIMIT 50`,
      values
    );
    return rows;
  },

  // Categories are salon-scoped (own row per salon) just like products, so
  // rolling them up across a branch owner's salons groups by category NAME
  // — same approach as the product barcode/name matching for transfers.
  async getCategoryBreakdown(branchOwnerId: string) {
    const { rows } = await pool.query(
      `SELECT c.name AS category_name, COUNT(p.id)::int AS product_count
       FROM branch_owner_salons bos
       JOIN products p ON p.salon_id = bos.salon_id AND p.is_active = true
       JOIN categories c ON c.id = p.category_id
       WHERE bos.branch_owner_id = $1
       GROUP BY c.name
       ORDER BY product_count DESC`,
      [branchOwnerId]
    );
    return rows;
  },

  async getProductsByCategory(branchOwnerId: string, categoryName: string) {
    const { rows } = await pool.query(
      `SELECT
         p.id, p.name, p.amount, p.measure_unit,
         COALESCE(s.business_name, s.slug, 'Unnamed') AS salon_name
       FROM branch_owner_salons bos
       JOIN salons s ON s.id = bos.salon_id
       JOIN products p ON p.salon_id = s.id AND p.is_active = true
       JOIN categories c ON c.id = p.category_id
       WHERE bos.branch_owner_id = $1 AND c.name = $2
       ORDER BY s.business_name ASC, p.name ASC`,
      [branchOwnerId, categoryName]
    );
    return rows;
  },

  async ensureTransferTable(): Promise<void> {
    await safeQuery(() =>
      pool.query(`
        CREATE TABLE IF NOT EXISTS branch_stock_transfers (
          id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          branch_owner_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          source_salon_id   UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
          dest_salon_id     UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
          source_product_id UUID NOT NULL,
          dest_product_id   UUID NOT NULL,
          product_name      TEXT NOT NULL,
          quantity          NUMERIC NOT NULL,
          created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CHECK (quantity > 0),
          CHECK (source_salon_id != dest_salon_id)
        );
      `)
    );
    // Additive columns for salons whose table was created before this pass
    // (matches this repo's convention: ALTER ... ADD COLUMN IF NOT EXISTS
    // rather than a formal migration, since no migration runner is wired up).
    await safeQuery(() =>
      pool.query(`ALTER TABLE branch_stock_transfers ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';`)
    );
    await safeQuery(() =>
      pool.query(`ALTER TABLE branch_stock_transfers ADD COLUMN IF NOT EXISTS reason TEXT;`)
    );
    await safeQuery(() =>
      pool.query(`ALTER TABLE branch_stock_transfers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`)
    );
    await safeQuery(() =>
      pool.query(`CREATE INDEX IF NOT EXISTS idx_branch_stock_transfers_owner ON branch_stock_transfers(branch_owner_id);`)
    );
    await safeQuery(() =>
      pool.query(`CREATE INDEX IF NOT EXISTS idx_branch_stock_transfers_status ON branch_stock_transfers(status);`)
    );
  },

  async ensureTable(): Promise<void> {
    await safeQuery(() =>
      pool.query(`
        CREATE TABLE IF NOT EXISTS branch_owner_salons (
          id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          branch_owner_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          salon_id         UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
          assigned_by      UUID REFERENCES users(id) ON DELETE SET NULL,
          created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          UNIQUE (branch_owner_id, salon_id)
        );
      `),
    );
    await safeQuery(() =>
      pool.query(`CREATE INDEX IF NOT EXISTS idx_branch_owner_salons_owner ON branch_owner_salons(branch_owner_id);`),
    );
    await safeQuery(() =>
      pool.query(`CREATE INDEX IF NOT EXISTS idx_branch_owner_salons_salon ON branch_owner_salons(salon_id);`),
    );
  },

};

export async function ensureBranchOwnerTables(): Promise<void> {
  await branchOwnerRepository.ensureTable();
  await branchOwnerRepository.ensureTransferTable();
}
