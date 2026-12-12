import { applyGeofenceFlag } from "../roster/geofence.service";
import { getSalonTimezone } from "../../config/salonTimezone";
import pool from "../../config/database";
import type { PoolClient } from "pg";
import { getIO, salonRoom, salonStaffRoom } from "../../config/socket";
import { attendanceActivity, validateBreak, type AttendanceBreak } from "./attendance.activity";
import type { Attendance, PunchPosition } from "./attendance.types";
import { AppError } from "../../middleware/error.middleware";
import { ownStaffId } from "../notifications/staffNotificationScope";
import { attendanceRepository } from "./attendance.repository";
import { assertNoOpenPreviousSession, notifyAttendanceBreak, notifyAttendancePunch, statusForPunch } from "./attendance.service";
import { salonDate, shiftWindow, type Shift } from "./staffAttendance.rules";
import { logPunch, snapshotDay, type Snapshot } from "./attendance.undo";

// A punch with nothing known about where it happened. The default, so an
// internal caller that has no device position behaves as before: it writes
// nulls, and on checkout COALESCE leaves any recorded coordinates alone.
const NO_POSITION: PunchPosition = { location: null, latitude: null, longitude: null };

async function assignedShift(staffId: string, date: string, db: Pick<PoolClient, "query"> = pool): Promise<Shift | null> {
  const { rows } = await db.query<Shift>(`SELECT start_time::text, end_time::text, is_available FROM staff_schedules
    WHERE staff_id = $1 AND (date = $2::date OR (date IS NULL AND day_of_week = EXTRACT(DOW FROM $2::date)))
    ORDER BY date NULLS LAST LIMIT 1`, [staffId, date]);
  return rows[0] ?? null;
}

export async function staffAttendanceState(userId: string, salonId: string, now = new Date()) {
  const staffId = await ownStaffId(userId, salonId);
  if (!staffId) throw new AppError(403, "Your account is not linked to an active staff member.", "STAFF_NOT_LINKED");
  const tz = await getSalonTimezone(salonId);
  let date = salonDate(now, tz);
  const today = date;
  const yesterday = salonDate(new Date(now.getTime() - 86400000), tz);
  const schedule = (day: string) => assignedShift(staffId, day);
  const [todayShift, priorShift] = await Promise.all([schedule(date), schedule(yesterday)]);
  let shift = todayShift;
  let window = shiftWindow(date, shift, tz);
  const priorWindow = shiftWindow(yesterday, priorShift, tz);
  if (priorWindow && now >= priorWindow.start && now < priorWindow.end) {
    date = yesterday; shift = priorShift; window = priorWindow;
  }
  // Fetch ALL unchecked days (not just the oldest one) so the app can show them all.
  const allOpenRows = await attendanceRepository.findOpenSessionsBefore(staffId, today);
  // The "active" date is the oldest open day (or today if none pending).
  const oldestOpen = allOpenRows[0] ?? null;
  if (oldestOpen) { date = oldestOpen.date; window = shiftWindow(date, await schedule(date), tz); }
  const record = await attendanceRepository.findByStaffAndDate(staffId, date);
  const activity = attendanceActivity(record, record?.breaks ?? [], now);
  const pending = Boolean(record?.check_in && !record.check_out && date < today && (!window || now >= window.end));
  const pendingReason = pending && !window ? "No assigned schedule is available for this attendance day. Ask your manager to correct the schedule." : null;

  // Build the full list of pending checkouts, enriched with each day's scheduled end.
  const pendingCheckouts = await Promise.all(
    allOpenRows.map(async (row) => {
      const rowShift = await schedule(row.date);
      const rowWindow = shiftWindow(row.date, rowShift, tz);
      const blocked = !rowWindow ? "No assigned schedule is available for this attendance day. Ask your manager to correct the schedule." : null;
      return {
        attendance_id: row.attendance_id,
        date: row.date,
        check_in: row.check_in,
        scheduled_end: rowWindow?.end.toISOString() ?? null,
        blocked_reason: blocked,
      };
    })
  );

  return {
    staff_id: staffId, date, today_date: today, server_time: now.toISOString(),
    // Single-item form kept for backwards compat; list form is the new source of truth.
    pending_checkout: pending ? pendingCheckouts[0] ?? null : null,
    pending_checkouts: pendingCheckouts,
    shift_start: record?.scheduled_start ?? window?.start.toISOString() ?? null, shift_end: record?.scheduled_end ?? window?.end.toISOString() ?? null,
    reminder_at: window?.reminderAt.toISOString() ?? null,
    ...activity,
    can_check_in: !pending && (activity.current_status === "NOT_CHECKED_IN" || activity.current_status === "ON_BREAK"),
    blocked_reason: pending ? pendingReason ?? "Complete the pending checkout before checking in for today." : activity.current_status === "CHECKED_OUT" ? "Your shift is complete." : null,
    checked_in: Boolean(record?.check_in), record: record ?? null,
  };
}

// Serialize transitions, including the first punch when no attendance row exists.
// afterCommit starts owner notifications as soon as the punch is saved, so the
// push does not also wait for the state reload below.
async function transition(userId: string, salonId: string, now: Date, action: (client: PoolClient, state: Awaited<ReturnType<typeof staffAttendanceState>>, record: Attendance | null, breaks: AttendanceBreak[]) => Promise<void>, afterCommit?: () => void, recordId?: string) {
  const staffId = await ownStaffId(userId, salonId);
  if (!staffId) throw new AppError(403, "Staff profile not found", "STAFF_NOT_LINKED");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [salonId + ":" + staffId]);
    const state = await staffAttendanceState(userId, salonId, now);
    const { rows } = await client.query<Attendance>(`SELECT *, date::text AS date FROM attendance WHERE salon_id = $1 AND staff_id = $2 AND ${recordId ? "id = $3" : "date = $3::date"} FOR UPDATE`, [salonId, staffId, recordId ?? state.date]);
    const record = rows[0] ?? null;
    const breaks = record ? (await client.query<AttendanceBreak>("SELECT * FROM attendance_breaks WHERE attendance_id = $1 ORDER BY actual_start", [record.id])).rows : [];
    await action(client, state, record, breaks);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK"); throw error;
  } finally { client.release(); }
  afterCommit?.();
  // Invalidation only: no staff data is sent through the existing salon socket.
  try { getIO().to([salonRoom(salonId), salonStaffRoom(salonId)]).emit("attendance:updated", {}); } catch { /* Socket not initialized in tests. */ }
  return staffAttendanceState(userId, salonId, now);
}

export async function staffSelfCheckIn(userId: string, salonId: string, now = new Date(), position: PunchPosition = NO_POSITION, punchTime = now) {
  let resumed: { record: Attendance; brk: AttendanceBreak } | null = null;
  let punch: { staffId: string; date: string; before: Snapshot | null | undefined } | null = null;
  const next = await transition(userId, salonId, now, async (client, state, record, breaks) => {
    if (state.pending_checkout) throw new AppError(409, "Complete the pending checkout before checking in for today.", "PREVIOUS_CHECKOUT_PENDING", state.pending_checkout);
    if (record?.check_out) throw new AppError(409, "This attendance day is complete.", "ALREADY_CHECKED_OUT");
    const active = breaks.find(item => !item.actual_end);
    if (active) {
      if (now <= new Date(active.actual_start)) throw new AppError(400, "Return must be after break start.", "INVALID_RETURN");
      await client.query("UPDATE attendance_breaks SET actual_end = $2, updated_at = NOW() WHERE id = $1", [active.id, now.toISOString()]);
      resumed = { record: record!, brk: { ...active, actual_end: now.toISOString() } };
    } else {
      if (record?.check_in) throw new AppError(409, "You are already working.", "ALREADY_CHECKED_IN");
      if (punchTime.getTime() !== now.getTime()) {
        const timeZone = await getSalonTimezone(salonId);
        const day = (date: Date) => date.toLocaleDateString("en-CA", { timeZone });
        if (day(punchTime) !== day(now)) throw new AppError(400, "Choose a check-in time for today.", "INVALID_PUNCH_TIME");
      }
      await assertNoOpenPreviousSession(state.staff_id, state.date);
      punch = { staffId: state.staff_id, date: state.date, before: await snapshotDay(salonId, state.staff_id, state.date, client) };
      // Same rule as the web and the devices (own shift, salon time zone, grace, Half Day Rule). It used to be saved as Present always.
      const status = await statusForPunch(salonId, state.staff_id, state.date, { checkIn: punchTime.toISOString() });
      await client.query(`INSERT INTO attendance (salon_id, staff_id, date, check_in, status, source, check_in_location, check_in_latitude, check_in_longitude, scheduled_start, scheduled_end)
        VALUES ($1,$2,$3::date,$4,$10,'manual',$5,$6,$7,$8,$9)
        ON CONFLICT (salon_id,staff_id,date) DO UPDATE SET check_in = EXCLUDED.check_in,
        status = CASE WHEN attendance.status = 'on_leave' THEN attendance.status ELSE EXCLUDED.status END,
        check_in_location = EXCLUDED.check_in_location, check_in_latitude = EXCLUDED.check_in_latitude,
        check_in_longitude = EXCLUDED.check_in_longitude, scheduled_start = EXCLUDED.scheduled_start,
        scheduled_end = EXCLUDED.scheduled_end, updated_at = NOW()`,
        [salonId, state.staff_id, state.date, punchTime.toISOString(), position.location, position.latitude, position.longitude, state.shift_start, state.shift_end, status]);
      // Geofence (QA P3-12..14): flag a punch made far from the branch, or with location off. Information only, never blocks.
      await applyGeofenceFlag(client, salonId, state.staff_id, state.date, position);
    }
    if (record) await client.query("UPDATE attendance SET updated_at = NOW() WHERE id = $1", [record.id]);
  }, () => { if (resumed) void notifyAttendanceBreak(resumed.record, resumed.brk, "end"); });
  const checkedIn = punch as { staffId: string; date: string; before: Snapshot | null | undefined } | null;
  if (checkedIn) await logPunch({ salonId, ...checkedIn, action: "check_in", source: "app", userId });
  if (!resumed && next.record) void notifyAttendancePunch(next.record, "in");
  return next;
}

export async function staffSelfStartBreak(userId: string, salonId: string, body: { from?: unknown; to?: unknown; request_id?: unknown; note?: unknown }, now = new Date()) {
  if (typeof body.request_id !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(body.request_id)) throw new AppError(400, "A valid request_id is required.", "INVALID_REQUEST_ID");
  if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > 500)) throw new AppError(400, "Note must be text of at most 500 characters.", "INVALID_NOTE");
  const note = typeof body.note === "string" ? body.note.trim() || null : null;
  let started: { record: Attendance; brk: AttendanceBreak } | null = null;
  return transition(userId, salonId, now, async (client, state, record, breaks) => {
    if (!record?.check_in) throw new AppError(400, "Check in before taking a break.", "NOT_CHECKED_IN");
    const previous = breaks.find(item => item.request_id === body.request_id);
    if (previous) {
      if ((previous.note ?? null) !== note) throw new AppError(409, "Request ID was already used for a different note.", "DUPLICATE_REQUEST");
      if (new Date(previous.planned_start).getTime() !== new Date(String(body.from)).getTime() || new Date(previous.planned_end).getTime() !== new Date(String(body.to)).getTime()) throw new AppError(409, "Request ID was already used for different times.", "DUPLICATE_REQUEST");
      // Retry: re-notifying is safe because notifications deduplicate on the break id.
      started = { record, brk: previous };
      return;
    }
    const day = { ...record, scheduled_start: record.scheduled_start ?? state.shift_start, scheduled_end: record.scheduled_end ?? state.shift_end };
    validateBreak(day, breaks, body.from, body.to, now);
    if (!record.scheduled_start) await client.query("UPDATE attendance SET scheduled_start = $2, scheduled_end = $3 WHERE id = $1", [record.id, day.scheduled_start, day.scheduled_end]);
    // A "From" chosen ahead of now is a genuine future-scheduled start, so honor it.
    // A "From" at or before now falls back to the server clock, same as before, so
    // staff can't backdate actual_start by submitting an earlier "From".
    const actualStart = new Date(String(body.from)).getTime() > now.getTime() ? String(body.from) : now.toISOString();
    started = { record, brk: (await client.query<AttendanceBreak>(`INSERT INTO attendance_breaks (attendance_id,request_id,planned_start,planned_end,actual_start,note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [record.id, body.request_id, body.from, body.to, actualStart, note])).rows[0] };
    await client.query("UPDATE attendance SET updated_at = NOW() WHERE id = $1", [record.id]);
  }, () => { if (started) void notifyAttendanceBreak(started.record, started.brk, "start"); });
}

export async function staffSelfCheckOut(userId: string, salonId: string, now = new Date(), position: PunchPosition = NO_POSITION, punchTime = now) {
  let punch: { staffId: string; date: string; before: Snapshot | null | undefined } | null = null;
  const next = await transition(userId, salonId, now, async (client, _state, record, breaks) => {
    if (_state.pending_checkout) throw new AppError(409, "Confirm the pending checkout to use the previous day's assigned schedule end.", "PENDING_CHECKOUT_CONFIRMATION_REQUIRED");
    if (!record?.check_in) throw new AppError(400, "You have not checked in.", "NOT_CHECKED_IN");
    if (record.check_out) throw new AppError(409, "This attendance day is complete.", "ALREADY_CHECKED_OUT");
    if (breaks.some(item => !item.actual_end)) throw new AppError(409, "Check in from your break before final checkout.", "ON_BREAK");
    const last = breaks.length ? breaks[breaks.length - 1].actual_end! : record.check_in;
    if (punchTime <= new Date(last)) throw new AppError(400, "Checkout must be after your current check-in.", "INVALID_CHECKOUT");
    const activity = attendanceActivity(record, breaks, punchTime);
    punch = { staffId: _state.staff_id, date: _state.date, before: await snapshotDay(salonId, _state.staff_id, _state.date, client) };
    const workedHours = activity.total_worked_seconds / 3600;
    // A Half Day set at check-in stays; otherwise the day is judged again by hours worked, against this staff member's own shift.
    let status = record.status;
    if (status !== "half_day") {
      status = await statusForPunch(salonId, _state.staff_id, _state.date, { checkIn: record.check_in, checkOut: punchTime.toISOString(), workedHours });
      if (record.status === "late" && status === "present") status = "late";
    }
    await client.query(`UPDATE attendance SET check_out = $2, hours_worked = $3,
      check_out_location = COALESCE($4, check_out_location),
      check_out_latitude = COALESCE($5, check_out_latitude),
      check_out_longitude = COALESCE($6, check_out_longitude),
      status = $7,
      updated_at = NOW() WHERE id = $1`,
      [record.id, punchTime.toISOString(), Number(workedHours.toFixed(2)), position.location, position.latitude, position.longitude, status]);
  });
  const checkedOut = punch as { staffId: string; date: string; before: Snapshot | null | undefined } | null;
  if (checkedOut) await logPunch({ salonId, ...checkedOut, action: "check_out", source: "app", userId });
  if (next.record) void notifyAttendancePunch(next.record, "out");
  return next;
}

// Explicit staff action only. The client supplies an identity, never a checkout
// timestamp: the server re-reads this staff member's assigned schedule under lock.
export async function staffSelfCompletePendingCheckOut(userId: string, salonId: string, attendanceId: string, now = new Date()) {
  return transition(userId, salonId, now, async (client, state, record, breaks) => {
    if (!record?.check_in) throw new AppError(404, "Pending attendance record not found.", "NOT_FOUND");
    if (record.check_out) return; // Safe retry; never overwrite an existing punch.
    const date = record.date;
    if (date >= state.today_date) throw new AppError(409, "This attendance day is not a pending previous shift.", "NOT_PENDING_CHECKOUT");
    const tz = await getSalonTimezone(salonId);
    const window = shiftWindow(date, await assignedShift(state.staff_id, date, client), tz);
    if (!window) throw new AppError(409, "No assigned schedule is available for this attendance day. Ask your manager to correct the schedule.", "SCHEDULE_REQUIRED");
    const end = window.end;
    if (end > now) throw new AppError(409, "This overnight shift has not ended yet.", "SHIFT_NOT_ENDED");
    if (end <= new Date(record.check_in) || breaks.some(b => new Date(b.actual_end ?? b.actual_start) > end)) {
      throw new AppError(409, "The assigned schedule ends before a recorded punch. Ask your manager to correct this attendance day.", "INVALID_CHECKOUT");
    }
    const next = await client.query<{ check_in: string }>("SELECT check_in FROM attendance WHERE salon_id = $1 AND staff_id = $2 AND date > $3::date AND check_in IS NOT NULL ORDER BY check_in LIMIT 1", [salonId, state.staff_id, date]);
    if (next.rows[0] && end > new Date(next.rows[0].check_in)) throw new AppError(409, "Scheduled checkout overlaps the next check-in. Ask your manager to correct this attendance day.", "OVERLAPPING_SESSION");
    // The staff member's explicit final checkout also ends an unfinished break.
    for (const brk of breaks.filter(b => !b.actual_end)) {
      await client.query("UPDATE attendance_breaks SET actual_end = $2, updated_at = NOW() WHERE id = $1 AND actual_end IS NULL", [brk.id, end.toISOString()]);
      brk.actual_end = end.toISOString();
    }
    const activity = attendanceActivity(record, breaks, end);
    await client.query(`UPDATE attendance SET check_out = $2, hours_worked = $3,
      note = concat_ws(E'\n', NULLIF(note, ''), 'Pending checkout completed by staff using the assigned schedule end.'), updated_at = NOW()
      WHERE id = $1 AND salon_id = $4 AND staff_id = $5 AND check_out IS NULL`,
      [record.id, end.toISOString(), Number((activity.total_worked_seconds / 3600).toFixed(2)), salonId, state.staff_id]);
  }, undefined, attendanceId);
}

// Completes pending checkouts for multiple previous days in one request.
// Each attendanceId is processed via the same locked transition as the single-day
// version; already-checked-out records are silently skipped (safe retry).
// Returns the final attendance state after all checkouts are applied.
export async function staffSelfBulkCheckOut(userId: string, salonId: string, attendanceIds: string[], now = new Date()) {
  if (!attendanceIds.length) throw new AppError(400, "No attendance IDs supplied.", "VALIDATION_ERROR");
  if (attendanceIds.length > 30) throw new AppError(400, "At most 30 records can be checked out at once.", "VALIDATION_ERROR");
  for (const id of attendanceIds) {
    // Skip records already checked out (safe retry); surface real errors.
    try {
      await staffSelfCompletePendingCheckOut(userId, salonId, id, now);
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === "ALREADY_CHECKED_OUT") continue;
      throw err;
    }
  }
  return staffAttendanceState(userId, salonId, now);
}
