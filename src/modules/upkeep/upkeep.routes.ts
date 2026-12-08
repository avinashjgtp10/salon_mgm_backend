// Add-ons > Cleaning & Maintenance. Tables: Migration/create_upkeep.sql. Owner and admin only for now.
import { Router, Request, Response, NextFunction } from "express";
import pool from "../../config/database";
import { authMiddleware } from "../../middleware/auth.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requireSalon } from "../../middleware/salon.middleware";
import { AppError } from "../../middleware/error.middleware";
import { getSalonTimezone } from "../../config/salonTimezone";
import { sendSuccess } from "../utils/response.util";
import { parseDone, parseSettings, parseTask } from "./upkeep.rules";

const router = Router();
const guard = [authMiddleware, requireSalon, roleMiddleware("salon_owner", "admin")];

type R = Request & { user: { userId: string; salonId: string } };
const h = (status: number, msg: string, fn: (req: R) => Promise<unknown>) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try { return sendSuccess(res, status, await fn(req as R), msg); } catch (e) { return next(e); }
  };
const notFound = () => new AppError(404, "Task not found", "NOT_FOUND");
const id = (r: R) => {
  const v = String(r.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(v)) throw notFound();
  return v;
};
const LOCAL = `'YYYY-MM-DD"T"HH24:MI'`;
const values = (t: ReturnType<typeof parseTask>) =>
  [t.kind, t.title, t.repeat_every, t.repeat_unit, t.next_due, t.staff_ids, t.description, t.vendor];

router.get("/", ...guard, h(200, "Tasks fetched", async (r) => {
  const salonId = r.user.salonId;
  const tz = await getSalonTimezone(salonId);
  const [tasks, history, staff] = await Promise.all([
    // Cleaning is overdue an hour after its time, maintenance from the next day.
    pool.query(
      `SELECT id, kind, title, repeat_every, repeat_unit, to_char(next_due, ${LOCAL}) AS next_due, staff_ids,
              description, vendor, status,
              CASE WHEN kind = 'cleaning' THEN next_due + INTERVAL '1 hour' < (NOW() AT TIME ZONE $2)
                   ELSE next_due::date < (NOW() AT TIME ZONE $2)::date END AS overdue
         FROM upkeep_tasks WHERE salon_id = $1 AND deleted_at IS NULL ORDER BY next_due`, [salonId, tz]),
    pool.query(
      `SELECT l.id, t.kind, t.title, to_char(l.due_at, ${LOCAL}) AS due_at, to_char(l.done_at, ${LOCAL}) AS done_at,
              l.cost, l.note, TRIM(CONCAT(s.first_name, ' ', COALESCE(s.last_name, ''))) AS done_by
         FROM upkeep_logs l
         JOIN upkeep_tasks t ON t.id = l.task_id
         LEFT JOIN staff s ON s.id = l.done_by AND s.salon_id = l.salon_id
        WHERE l.salon_id = $1 ORDER BY l.done_at DESC LIMIT 500`, [salonId]),
    pool.query(
      `SELECT id, TRIM(CONCAT(first_name, ' ', COALESCE(last_name, ''))) AS name FROM staff
        WHERE salon_id = $1 AND COALESCE(is_active, TRUE) ORDER BY first_name, last_name`, [salonId]),
  ]);
  const { rows: [now] } = await pool.query(`SELECT to_char(NOW() AT TIME ZONE $1, ${LOCAL}) AS now`, [tz]);
  return { now: now.now, tasks: tasks.rows, history: history.rows, staff: staff.rows };
}));

// Reminder settings. Registered before "/:id".
const DEFAULTS = { enabled: true, cleaning_before_minutes: 0, maintenance_before_days: 7, overdue_repeat_hours: 24 };

router.get("/settings", ...guard, h(200, "Settings fetched", async (r) => {
  const { rows } = await pool.query(
    `SELECT enabled, cleaning_before_minutes, maintenance_before_days, overdue_repeat_hours FROM upkeep_settings WHERE salon_id = $1`,
    [r.user.salonId]);
  return rows[0] ?? DEFAULTS;
}));

router.put("/settings", ...guard, h(200, "Settings saved", async (r) => {
  const s = parseSettings(r.body);
  await pool.query(
    `INSERT INTO upkeep_settings (salon_id, enabled, cleaning_before_minutes, maintenance_before_days, overdue_repeat_hours)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (salon_id) DO UPDATE SET enabled = $2, cleaning_before_minutes = $3, maintenance_before_days = $4, overdue_repeat_hours = $5`,
    [r.user.salonId, s.enabled, s.cleaning_before_minutes, s.maintenance_before_days, s.overdue_repeat_hours]);
  return s;
}));

router.post("/", ...guard, h(201, "Task created", async (r) => {
  const { rows } = await pool.query(
    `INSERT INTO upkeep_tasks (kind, title, repeat_every, repeat_unit, next_due, staff_ids, description, vendor, salon_id)
     VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8, $9) RETURNING id`,
    [...values(parseTask(r.body)), r.user.salonId]);
  return rows[0];
}));

router.put("/:id", ...guard, h(200, "Task updated", async (r) => {
  const { rowCount } = await pool.query(
    `UPDATE upkeep_tasks SET kind = $1, title = $2, repeat_every = $3, repeat_unit = $4, next_due = $5,
            staff_ids = $6::uuid[], description = $7, vendor = $8
      WHERE salon_id = $9 AND id = $10 AND deleted_at IS NULL`,
    [...values(parseTask(r.body)), r.user.salonId, id(r)]);
  if (!rowCount) throw notFound();
  return null;
}));

router.post("/:id/start", ...guard, h(200, "Task started", async (r) => {
  const { rowCount } = await pool.query(
    `UPDATE upkeep_tasks SET status = 'in_progress' WHERE salon_id = $1 AND id = $2 AND deleted_at IS NULL`,
    [r.user.salonId, id(r)]);
  if (!rowCount) throw notFound();
  return null;
}));

// Done: log it, then count the next date from when it was done (a day-or-longer repeat keeps its time of day).
router.post("/:id/complete", ...guard, h(200, "Task completed", async (r) => {
  const done = parseDone(r.body);
  const tz = await getSalonTimezone(r.user.salonId);
  // One statement: due_at must still match, so a second click cannot log the same round twice.
  const { rowCount } = await pool.query(
    `WITH old AS (
       SELECT id, next_due, repeat_every, repeat_unit, NOW() AT TIME ZONE $3 AS now
         FROM upkeep_tasks
        WHERE salon_id = $1 AND id = $2 AND deleted_at IS NULL AND to_char(next_due, ${LOCAL}) = $4
        FOR UPDATE
     ), moved AS (
       UPDATE upkeep_tasks t SET status = 'pending', next_due = CASE old.repeat_unit
                WHEN 'hours'  THEN date_trunc('minute', old.now) + make_interval(hours => old.repeat_every)
                WHEN 'days'   THEN (old.now::date + make_interval(days => old.repeat_every))::date + old.next_due::time
                WHEN 'weeks'  THEN (old.now::date + make_interval(weeks => old.repeat_every))::date + old.next_due::time
                ELSE (old.now::date + make_interval(months => old.repeat_every))::date + old.next_due::time END
         FROM old WHERE t.id = old.id
       RETURNING t.id
     )
     INSERT INTO upkeep_logs (salon_id, task_id, due_at, done_at, done_by, cost, note)
     SELECT $1, old.id, old.next_due, old.now, $5, $6, $7 FROM old JOIN moved ON moved.id = old.id`,
    [r.user.salonId, id(r), tz, done.due_at, done.done_by, done.cost, done.note]);
  if (!rowCount) throw new AppError(409, "This task has already changed. Refresh and try again.", "STALE_TASK");
  return null;
}));

router.delete("/:id", ...guard, h(200, "Task deleted", async (r) => {
  const { rowCount } = await pool.query(
    `UPDATE upkeep_tasks SET deleted_at = NOW() WHERE salon_id = $1 AND id = $2 AND deleted_at IS NULL`,
    [r.user.salonId, id(r)]);
  if (!rowCount) throw notFound();
  return null;
}));

export default router;
