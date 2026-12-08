import pool from "../../config/database";
import logger from "../../config/logger";
import { getIO, salonRoom } from "../../config/socket";
import { ACCOUNT_MODULE, DOWNLOAD_MODULE, toIPv4, type ActivityAction } from "./activity-logs.rules";

/** The log shows recent activity only. Older rows stay in the table but are never returned. */
export const VISIBLE_HOURS = 48;
const RECENT = `created_at >= NOW() - INTERVAL '${VISIBLE_HOURS} hours'`;

let tableReady: Promise<void> | null = null;

/** Idempotent bootstrap, same SQL as Migration/create_salon_activity_logs.sql. */
export function ensureTable(): Promise<void> {
  if (!tableReady) {
    tableReady = pool
      .query(
        `CREATE TABLE IF NOT EXISTS salon_activity_logs (
           id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
           salon_id     UUID NOT NULL,
           user_id      UUID NOT NULL,
           user_name    VARCHAR(255) NOT NULL,
           user_role    VARCHAR(30),
           action       VARCHAR(10) NOT NULL,
           module       VARCHAR(40) NOT NULL,
           entity_id    TEXT,
           description  VARCHAR(400) NOT NULL,
           ip_address   VARCHAR(64),
           created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
         );
         ALTER TABLE salon_activity_logs ADD COLUMN IF NOT EXISTS ip_address VARCHAR(64);
         ALTER TABLE salon_activity_logs DROP CONSTRAINT IF EXISTS salon_activity_logs_action_check;
         ALTER TABLE salon_activity_logs ADD CONSTRAINT salon_activity_logs_action_check
           CHECK (action IN ('add','edit','update','delete','login','logout','download'));
         CREATE INDEX IF NOT EXISTS idx_salon_activity_logs_salon_date ON salon_activity_logs (salon_id, created_at DESC);`,
      )
      .then(() => undefined)
      .catch((e) => { tableReady = null; throw e; });
  }
  return tableReady;
}

export interface NewActivity {
  salonId: string;
  userId: string;
  userRole: string | null;
  action: ActivityAction;
  module: string;
  entityId: string | null;
  description: string;
  ipAddress: string | null;
}

export interface ActivityFilters {
  from?: string;
  to?: string;
  userIds?: string[];
  actions?: string[];
  modules?: string[];
  search?: string;
  page: number;
  limit: number;
}

// Tables whose record name can be read from the id in the URL. Fixed strings only: nothing from the request
// is ever placed into the SQL text.
const LABEL_QUERIES: Record<string, string> = {
  "clients": `SELECT salon_id, full_name AS label FROM clients WHERE id::text = $1`,
  "staff": `SELECT salon_id, TRIM(CONCAT_WS(' ', first_name, last_name)) AS label FROM staff WHERE id::text = $1`,
  "services": `SELECT salon_id, name AS label FROM services WHERE id::text = $1`,
  "products": `SELECT salon_id, name AS label FROM products WHERE id::text = $1`,
  "categories": `SELECT salon_id, name AS label FROM categories WHERE id::text = $1`,
  "memberships": `SELECT salon_id, name AS label FROM memberships WHERE id::text = $1`,
  "packages": `SELECT salon_id, name AS label FROM packages WHERE id::text = $1`,
  "enquiries": `SELECT salon_id, name AS label FROM enquiries WHERE id::text = $1`,
  "coupons": `SELECT salon_id, code AS label FROM coupons WHERE id::text = $1`,
};

export const activityLogsRepository = {
  async findRecordLabel(resource: string, id: string): Promise<{ salonId: string; label: string } | null> {
    const sql = LABEL_QUERIES[resource];
    if (!sql) return null;
    const { rows } = await pool.query(sql, [id]);
    return rows[0]?.label ? { salonId: String(rows[0].salon_id), label: String(rows[0].label) } : null;
  },

  async insert(a: NewActivity): Promise<void> {
    await ensureTable();
    // The name is copied into the row, so the history still reads correctly after the user is renamed or removed.
    await pool.query(
      `INSERT INTO salon_activity_logs (salon_id, user_id, user_name, user_role, action, module, entity_id, description, ip_address)
       VALUES ($1, $2,
               COALESCE((SELECT COALESCE(NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), ''), email) FROM users WHERE id = $2), 'Unknown user'),
               $3, $4, $5, $6, $7, $8)`,
      [a.salonId, a.userId, a.userRole, a.action, a.module, a.entityId, a.description.slice(0, 400), a.ipAddress],
    );
  },

  /**
   * Sign-in / sign-out entry. Never throws and is not awaited by callers: logging must not slow or fail a login.
   * Super admins and anyone without a salon are skipped (the log is per salon).
   */
  async recordSession(p: { userId: string; role?: string | null; salonId?: string | null; action: "login" | "logout"; ip?: string | null }): Promise<void> {
    try {
      if (p.role === "super_admin") return;
      let salonId = p.salonId ?? null;
      if (!salonId) {
        const { rows: owned } = await pool.query(`SELECT id FROM salons WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 1`, [p.userId]);
        salonId = owned[0]?.id
          ?? (await pool.query(`SELECT salon_id FROM staff WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [p.userId])).rows[0]?.salon_id
          ?? null;
      }
      if (!salonId) return;
      let role = p.role ?? null;
      if (!role) role = (await pool.query(`SELECT role FROM users WHERE id = $1`, [p.userId])).rows[0]?.role ?? null;
      if (role === "super_admin") return;
      await this.insert({
        salonId: String(salonId), userId: p.userId, userRole: role, action: p.action, module: ACCOUNT_MODULE, entityId: null,
        description: p.action === "login" ? "Signed in" : "Signed out", ipAddress: toIPv4(p.ip),
      });
      try { getIO().to(salonRoom(String(salonId))).emit("activity_log:changed"); } catch { /* socket server not started */ }
    } catch (err: any) {
      logger.warn("[activity-log] session entry failed", { message: err?.message });
    }
  },

  /** A file the browser built itself (see POST /activity-logs/downloads). */
  async recordDownload(p: { salonId: string; userId: string; role: string | null; name: string; format: string; ip?: string | null }): Promise<void> {
    const type = ({ csv: "CSV", excel: "Excel", pdf: "PDF" } as Record<string, string>)[p.format] ?? p.format;
    await this.insert({
      salonId: p.salonId, userId: p.userId, userRole: p.role, action: "download", module: DOWNLOAD_MODULE, entityId: null,
      description: `Downloaded ${p.name} file (${type})`, ipAddress: toIPv4(p.ip),
    });
    try { getIO().to(salonRoom(p.salonId)).emit("activity_log:changed"); } catch { /* socket server not started */ }
  },

  async list(salonId: string, timezone: string, f: ActivityFilters) {
    await ensureTable();
    const params: unknown[] = [salonId];
    const where = ["salon_id = $1", RECENT];
    const bind = (v: unknown) => { params.push(v); return `$${params.length}`; };

    // Dates are calendar days in the SALON's timezone. "to" is inclusive, so compare with the start of the next day.
    if (f.from) where.push(`created_at >= (${bind(f.from)}::date)::timestamp AT TIME ZONE ${bind(timezone)}`);
    if (f.to) where.push(`created_at < (${bind(f.to)}::date + 1)::timestamp AT TIME ZONE ${bind(timezone)}`);
    if (f.userIds?.length) where.push(`user_id::text = ANY(${bind(f.userIds)}::text[])`);
    if (f.actions?.length) where.push(`action = ANY(${bind(f.actions)}::text[])`);
    if (f.modules?.length) where.push(`module = ANY(${bind(f.modules)}::text[])`);
    if (f.search) {
      const term = bind(`%${f.search.replace(/[\\%_]/g, "\\$&")}%`);
      where.push(`(description ILIKE ${term} OR user_name ILIKE ${term})`);
    }

    const whereSql = where.join(" AND ");
    const countParams = [...params];
    const limit = bind(f.limit);
    const offset = bind((f.page - 1) * f.limit);

    const [{ rows }, { rows: count }] = await Promise.all([
      pool.query(
        `SELECT id, user_id, user_name, user_role, action, module, entity_id, description, ip_address, created_at
           FROM salon_activity_logs WHERE ${whereSql}
          ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`,
        params,
      ),
      pool.query(`SELECT COUNT(*)::int AS total FROM salon_activity_logs WHERE ${whereSql}`, countParams),
    ]);
    // Also converts rows saved before addresses were written in IPv4 form.
    const items = rows.map((r) => ({ ...r, ip_address: toIPv4(r.ip_address) }));
    return { items, total: count[0].total as number, page: f.page, limit: f.limit };
  },

  /** Everyone who appears in this salon's log, for the "User" filter. */
  async users(salonId: string) {
    await ensureTable();
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (user_id) user_id AS id, user_name AS name
         FROM salon_activity_logs WHERE salon_id = $1 AND ${RECENT} ORDER BY user_id, created_at DESC`,
      [salonId],
    );
    return rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  },
};
