// Cleaning & Maintenance reminders, posted to the notification bell: the owner and managers see all of them, assigned
// staff see their own. Each UPDATE claims its rows, so two servers (or two sweeps) never send the same one twice.
import pool from "../../config/database";
import logger from "../../config/logger";
import { getIO, salonRoom } from "../../config/socket";
import { notificationsRepository } from "../notifications/notifications.repository";

const SWEEP_EVERY_MS = 60_000;
let timer: NodeJS.Timeout | null = null;
let running = false;

// One row per salon with live tasks: its clock and its settings (defaults until it saves its own).
const SALONS = `
  WITH cfg AS (
    SELECT s.id AS salon_id, NOW() AT TIME ZONE COALESCE(NULLIF(s.timezone, ''), 'Asia/Kolkata') AS now,
           COALESCE(u.enabled, TRUE) AS enabled, COALESCE(u.cleaning_before_minutes, 0) AS clean_min,
           COALESCE(u.maintenance_before_days, 7) AS maint_days, COALESCE(u.overdue_repeat_hours, 24) AS repeat_hours
      FROM salons s LEFT JOIN upkeep_settings u ON u.salon_id = s.id
     WHERE s.id IN (SELECT salon_id FROM upkeep_tasks WHERE deleted_at IS NULL)
  )`;

const DUE_SOON = `${SALONS}
  UPDATE upkeep_tasks t SET reminded_due = t.next_due
    FROM cfg
   WHERE t.salon_id = cfg.salon_id AND cfg.enabled AND t.deleted_at IS NULL
     AND t.reminded_due IS DISTINCT FROM t.next_due
     AND cfg.now >= t.next_due - CASE WHEN t.kind = 'cleaning' THEN make_interval(mins => cfg.clean_min)
                                      ELSE make_interval(days => cfg.maint_days) END
     AND NOT (CASE WHEN t.kind = 'cleaning' THEN t.next_due + INTERVAL '1 hour' < cfg.now ELSE t.next_due::date < cfg.now::date END)
  RETURNING t.salon_id, t.id, t.title, to_char(t.next_due, 'DD-MM-YYYY HH24:MI') AS due,
            ARRAY(SELECT st.user_id::text FROM staff st WHERE st.id = ANY(t.staff_ids) AND st.salon_id = t.salon_id AND st.user_id IS NOT NULL) AS users`;

const OVERDUE = `${SALONS}
  UPDATE upkeep_tasks t SET overdue_alerted_at = cfg.now
    FROM cfg
   WHERE t.salon_id = cfg.salon_id AND cfg.enabled AND t.deleted_at IS NULL
     AND (CASE WHEN t.kind = 'cleaning' THEN t.next_due + INTERVAL '1 hour' < cfg.now ELSE t.next_due::date < cfg.now::date END)
     AND (t.overdue_alerted_at IS NULL OR t.overdue_alerted_at < t.next_due
          OR t.overdue_alerted_at <= cfg.now - make_interval(hours => cfg.repeat_hours))
  RETURNING t.salon_id, t.title`;

async function post(salonId: string, title: string, body: string, users: string[] = [], taskId?: string) {
  const notification = await notificationsRepository.create({
    salon_id: salonId, type: "upkeep", title, body, reference_id: taskId, recipient_user_ids: users,
  });
  try { getIO().to(salonRoom(salonId)).emit("notification", notification); } catch { /* the bell reads it on its next load */ }
}

export async function runUpkeepReminderSweep() {
  if (running) return;
  running = true;
  try {
    const { rows: soon } = await pool.query(DUE_SOON);
    for (const t of soon) await post(t.salon_id, `Reminder: ${t.title}`, `Due ${t.due}`, t.users, t.id);

    // Overdue tasks go out as one message per salon, so a busy day doesn't flood the bell.
    const { rows: late } = await pool.query(OVERDUE);
    const bySalon = new Map<string, string[]>();
    for (const t of late) bySalon.set(t.salon_id, [...(bySalon.get(t.salon_id) ?? []), t.title]);
    for (const [salonId, titles] of bySalon) {
      await post(salonId, `Overdue tasks: ${titles.length}`, titles.slice(0, 5).join(", ") + (titles.length > 5 ? "…" : ""));
    }
  } catch (err: any) {
    if (err?.code !== "42P01" && err?.code !== "42703") throw err; // tables not created on this database yet
  } finally {
    running = false;
  }
}

export function startUpkeepReminderScheduler() {
  if (timer) return;
  const sweep = () => void runUpkeepReminderSweep().catch((error) => logger.error("Upkeep reminder sweep failed", { error: error?.message }));
  timer = setInterval(sweep, SWEEP_EVERY_MS);
}
