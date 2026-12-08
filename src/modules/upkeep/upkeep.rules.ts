import { AppError } from "../../middleware/error.middleware";

const bad = (m: string) => new AppError(400, m, "VALIDATION_ERROR");
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max) || null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export function parseTask(body: any) {
  const kind = body?.kind;
  if (kind !== "cleaning" && kind !== "maintenance") throw bad("Choose cleaning or maintenance");
  const title = text(body.title, 120);
  if (!title) throw bad("Task name is required");
  const every = Number(body.repeat_every);
  if (!Number.isInteger(every) || every < 1 || every > 365) throw bad("Repeat must be a whole number from 1 to 365");
  if (!["hours", "days", "weeks", "months"].includes(body.repeat_unit)) throw bad("Choose how often it repeats");
  const due = String(body.next_due ?? "");
  if (!LOCAL_TIME.test(due) || Number.isNaN(Date.parse(due))) throw bad("Next date and time are required");
  const staff: unknown[] = Array.isArray(body.staff_ids) ? body.staff_ids : [];
  return {
    kind, title, repeat_every: every, repeat_unit: body.repeat_unit as string, next_due: due,
    staff_ids: staff.filter((s): s is string => typeof s === "string" && UUID.test(s)),
    description: text(body.description, 1000),
    vendor: kind === "maintenance" ? text(body.vendor, 160) : null,
  };
}

export function parseDone(body: any) {
  const cost = Number(body?.cost || 0);
  if (!Number.isFinite(cost) || cost < 0 || cost >= 1e10) throw bad("Cost must be zero or more");
  const doneBy = String(body?.done_by ?? "");
  return { due_at: String(body?.due_at ?? ""), done_by: UUID.test(doneBy) ? doneBy : null, cost, note: text(body?.note, 1000) };
}

export function parseSettings(body: any) {
  const whole = (v: unknown, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw bad("Check the reminder settings");
    return n;
  };
  return {
    enabled: body?.enabled !== false,
    cleaning_before_minutes: whole(body?.cleaning_before_minutes, 0, 1440),
    maintenance_before_days: whole(body?.maintenance_before_days, 0, 60),
    overdue_repeat_hours: whole(body?.overdue_repeat_hours, 1, 168),
  };
}
