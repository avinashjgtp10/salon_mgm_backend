import pool from "../../config/database";
import type { PoolClient } from "pg";
import logger from "../../config/logger";
import { getIO, salonRoom, salonStaffRoom } from "../../config/socket";

// Marks a no-show as Absent (BUG-4). A staff member who is rostered on a day, whose shift has ended, and who has no attendance row
// and no approved leave gets an Absent row for that day. Safe to run again and again: it never touches a day that already has a row,
// so a punch, a manual mark or an earlier Absent is always left alone. It looks back to the 1st of the salon's current month, so a
// missed run (server down) is caught up on the next one.
//
// Only salons that actually use attendance are looked at (some check-in within the last 45 days). A salon that has shifts set up
// but never records attendance would otherwise see every rostered day turn Absent.
const LOCK_ID = 73190413;
const EVERY_MS = 60 * 60 * 1000;
const TZ = "COALESCE(NULLIF(sal.timezone, ''), 'Asia/Kolkata')";

let timer: NodeJS.Timeout | null = null;
let running = false;

// A salon holiday is never an absence (QA P3-11). Dropped when the holidays table does not exist yet (Phase 3 SQL not run).
const HOLIDAY_CLAUSE = "\n         AND NOT EXISTS (SELECT 1 FROM salon_holidays h WHERE h.salon_id = s.salon_id AND h.date = days.day::date)";

export async function runAutoAbsentSweep(): Promise<number> {
  if (running) return 0;
  running = true;
  let client: PoolClient | undefined;
  let locked = false;
  try {
    client = await pool.connect();
    const lock = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [LOCK_ID]);
    locked = lock.rows[0]?.locked === true;
    if (!locked) return 0;
    const buildSql = (holidayClause: string) =>
      `INSERT INTO attendance (salon_id, staff_id, date, status, source, note)
       SELECT s.salon_id, s.id, days.day::date, 'absent', 'manual', 'Auto-marked absent: no check-in on a rostered day'
       FROM staff s
       JOIN salons sal ON sal.id = s.salon_id
       CROSS JOIN LATERAL (SELECT (NOW() AT TIME ZONE ${TZ})::date AS today) t
       CROSS JOIN LATERAL generate_series(date_trunc('month', t.today)::date, t.today, interval '1 day') AS days(day)
       JOIN LATERAL (
         SELECT ss.* FROM staff_schedules ss WHERE ss.staff_id = s.id
           AND (ss.date = days.day::date OR (ss.date IS NULL AND ss.day_of_week = EXTRACT(DOW FROM days.day)))
         ORDER BY ss.date NULLS LAST LIMIT 1
       ) shift ON shift.is_available = true AND shift.start_time IS NOT NULL AND shift.end_time IS NOT NULL
       WHERE s.is_active = true
         AND days.day::date >= COALESCE(s.joined_date::date, s.created_at::date)
         AND NOW() >= ((days.day::date + shift.end_time + CASE WHEN shift.end_time <= shift.start_time THEN interval '1 day' ELSE interval '0 days' END) AT TIME ZONE ${TZ})
         AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.salon_id = s.salon_id AND a.staff_id = s.id AND a.date = days.day::date)
         AND NOT EXISTS (SELECT 1 FROM staff_leaves l WHERE l.staff_id = s.id AND l.status = 'approved' AND days.day::date BETWEEN l.start_date::date AND l.end_date::date)
         AND EXISTS (SELECT 1 FROM attendance u WHERE u.salon_id = s.salon_id AND u.check_in IS NOT NULL AND u.date >= t.today - 45)${holidayClause}
       ON CONFLICT (salon_id, staff_id, date) DO NOTHING
       RETURNING salon_id`;
    let rows: { salon_id: string }[];
    try {
      rows = (await client.query<{ salon_id: string }>(buildSql(HOLIDAY_CLAUSE))).rows;
    } catch (error: any) {
      if (error?.code !== "42P01") throw error;
      rows = (await client.query<{ salon_id: string }>(buildSql(""))).rows;
    }
    if (rows.length) {
      logger.info("attendance.autoAbsent", { marked: rows.length });
      for (const salonId of new Set(rows.map(r => r.salon_id))) {
        // Invalidation only (no staff data is sent): open attendance screens refetch.
        try { getIO().to([salonRoom(salonId), salonStaffRoom(salonId)]).emit("attendance:updated", {}); } catch { /* Socket not initialized in tests. */ }
      }
    }
    return rows.length;
  } finally {
    if (locked && client) await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
    client?.release();
    running = false;
  }
}

export function startAutoAbsentScheduler() {
  if (timer) return;
  const sweep = () => void runAutoAbsentSweep().catch(error => logger.error("Auto-absent sweep failed", { error }));
  setTimeout(sweep, 30_000); // shortly after start, then hourly
  timer = setInterval(sweep, EVERY_MS);
}
export function stopAutoAbsentScheduler() { if (timer) clearInterval(timer); timer = null; }
