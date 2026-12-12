import { attendanceActivity } from "./attendance.activity";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { attendanceRepository } from "./attendance.repository";
import { getSalonTimezone, salonWallClockAt } from "../../config/salonTimezone";
import { notificationsService } from "../notifications/notifications.service";
import {
    Attendance,
    AttendanceSettings,
    AttendanceStatus,
    CheckInBody,
    CheckOutBody,
    PushAttendanceBody,
    ManualMarkBody,
    UpdateAttendanceBody,
    UpdateSettingsBody,
    DailySummary,
    TodayStaffRecord,
    StaffPresence,
} from "./attendance.types";
import { loadStaffPresence } from "./attendance.presence";
import { distanceInMetres, getSalonPosition, toCoordinate, type Position } from "./attendance.distance";
import { logPunch, snapshotDay, type PunchSource } from "./attendance.undo";
import { shiftWindow, zonedInstant } from "./staffAttendance.rules";
import { calcStatus } from "./attendance.status";
import { getIO, salonRoom, salonStaffRoom } from "../../config/socket";
import { getSalonDateLocale } from "../../config/currency";
import { salonTranslator } from "../../config/i18n";

// Invalidation only (no staff data is sent): open Calendars / Quick Sale screens refetch staff-presence
// when they hear this, instead of polling for it.
export function emitAttendanceUpdated(salonId: string): void {
    try { getIO().to([salonRoom(salonId), salonStaffRoom(salonId)]).emit("attendance:updated", {}); } catch { /* Socket not initialized in tests. */ }
}

// ── Helpers ────────────────────────────────────────────────────────────────────

async function todayInSalon(salonId: string): Promise<string> {
    return new Date().toLocaleDateString("en-CA", { timeZone: await getSalonTimezone(salonId) }); // YYYY-MM-DD
}

function hoursFromTimestamps(checkIn: string, checkOut: string): number {
    const diff = new Date(checkOut).getTime() - new Date(checkIn).getTime();
    return Math.max(0, parseFloat((diff / 3_600_000).toFixed(2)));
}

// The instant this staff member's shift starts on `date`, in the SALON's time zone (never UTC, never the server's zone).
// Their own assigned shift wins; with no schedule row at all the salon-wide shift_start is used. A scheduled day off (or a shift
// with no start) has nothing to be late for, so it returns null.
export async function resolveShiftStart(salonId: string, staffId: string, date: string, settings?: AttendanceSettings): Promise<Date | null> {
    const tz = await getSalonTimezone(salonId);
    const shift = await attendanceRepository.findAssignedShift(staffId, date);
    if (shift) return shift.is_available && shift.start_time ? zonedInstant(date, shift.start_time.slice(0, 5), tz) : null;
    const s = settings ?? await attendanceService.getSettings(salonId);
    return zonedInstant(date, String(s.shift_start).slice(0, 5), tz);
}

// The ONE way a status is decided on the server. A status sent by a client is never used: web, staff app and device punches
// all go through here, so the same times always give the same result.
export async function statusForPunch(
    salonId: string,
    staffId: string,
    date: string,
    punch: { checkIn: string; checkOut?: string | null; workedHours?: number },
): Promise<AttendanceStatus> {
    const settings = await attendanceService.getSettings(salonId);
    const shiftStart = await resolveShiftStart(salonId, staffId, date, settings);
    return calcStatus({ ...punch, shiftStart, settings, staffId });
}

function salonClock(timestamp: string, timeZone: string) {
    const offsetMs = salonWallClockAt(new Date(timestamp), timeZone).getTime() - new Date(timestamp).getTime();
    const ist = new Date(new Date(timestamp).getTime() + offsetMs);
    const hour = ist.getUTCHours();
    return {
        clock: `${String(hour % 12 || 12).padStart(2, "0")}:${String(ist.getUTCMinutes()).padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`,
        day: `${String(ist.getUTCDate()).padStart(2, "0")}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}-${ist.getUTCFullYear()}`,
    };
}

async function attendanceStaffName(record: Attendance) {
    const details = await attendanceRepository.findById(record.id);
    if (!details || details.salon_id !== record.salon_id || details.staff_id !== record.staff_id) return null;
    return details.staff_name?.trim() || "";
}

export async function notifyAttendancePunch(record: Attendance, action: "in" | "out"): Promise<void> {
    emitAttendanceUpdated(record.salon_id);
    try {
        const timestamp = action === "in" ? record.check_in : record.check_out;
        if (!timestamp) return;
        // null = this attendance row does not belong to a staff member of the salon: send nothing (unchanged). A blank name falls back to a generic one.
        const rawName = await attendanceStaffName(record);
        if (rawName === null) return;
        const nt = await salonTranslator(record.salon_id);
        const name = rawName || nt("notify.attendance.staffFallback");
        const { clock, day } = salonClock(timestamp, await getSalonTimezone(record.salon_id));
        const kind = action === "in" ? "checkedIn" : "checkedOut";
        await notificationsService.create({
            salon_id: record.salon_id,
            reference_id: record.id,
            type: "attendance",
            title: nt(`notify.attendance.${kind}.title`),
            body: nt(`notify.attendance.${kind}.body`, { name, clock, day }),
            event_key: "otherUpdates",
        }, { deduplicate: true, persistWhenPushDisabled: true });
    } catch (error: any) {
        // Attendance is already saved; notification outages must not undo punches.
        logger.error("Attendance notification failed", {
            attendanceId: record.id, salonId: record.salon_id, action, message: error?.message,
        });
    }
}

// Keyed on the break id (not the attendance id) so every break in a day gets
// its own owner notification while a retried request still sends only one.
export async function notifyAttendanceBreak(
    record: Attendance,
    brk: { id: string; planned_end: string; actual_start: string; actual_end: string | null; note?: string | null },
    action: "start" | "end",
): Promise<void> {
    emitAttendanceUpdated(record.salon_id);
    try {
        const timestamp = action === "start" ? brk.actual_start : brk.actual_end;
        if (!timestamp) return;
        // null = this attendance row does not belong to a staff member of the salon: send nothing (unchanged). A blank name falls back to a generic one.
        const rawName = await attendanceStaffName(record);
        if (rawName === null) return;
        const nt = await salonTranslator(record.salon_id);
        const name = rawName || nt("notify.attendance.staffFallback");
        const tz = await getSalonTimezone(record.salon_id);
        const { clock, day } = salonClock(timestamp, tz);
        const note = brk.note?.trim() ? nt("notify.attendance.breakNote", { note: brk.note.trim() }) : "";
        await notificationsService.create({
            salon_id: record.salon_id,
            reference_id: brk.id,
            type: "attendance",
            title: nt(action === "start" ? "notify.attendance.breakStart.title" : "notify.attendance.breakEnd.title"),
            body: action === "start"
                ? nt("notify.attendance.breakStart.body", { name, clock, day, until: salonClock(brk.planned_end, tz).clock, note })
                : nt("notify.attendance.breakEnd.body", { name, clock, day }),
            event_key: "otherUpdates",
        }, { deduplicate: true, persistWhenPushDisabled: true });
    } catch (error: any) {
        // The break is already saved; notification outages must not undo it.
        logger.error("Attendance break notification failed", {
            attendanceId: record.id, breakId: brk.id, salonId: record.salon_id, action, message: error?.message,
        });
    }
}

// upsertSettings() builds its SQL column list directly from this object's keys,
// so only real attendance_settings columns may pass through — otherwise any
// unexpected body field (e.g. salon_id, id) becomes a literal SQL column
// reference and breaks or corrupts the query.
const UPDATABLE_SETTINGS_FIELDS: (keyof UpdateSettingsBody)[] = [
    "shift_start", "shift_end", "grace_minutes",
    "min_full_day_hours", "min_half_day_hours",
    "attendance_bonus", "commission_threshold_days",
    "active", "threshold_hours",
    "half_day_deduction_amount", "staff_scope", "selected_staff_ids",
    "require_checkin_for_visibility",
];

function sanitizeSettingsUpdate(data: UpdateSettingsBody): UpdateSettingsBody {
    const clean: UpdateSettingsBody = {};
    for (const key of UPDATABLE_SETTINGS_FIELDS) {
        if (data[key] !== undefined) (clean as any)[key] = data[key];
    }
    return clean;
}

function defaultSettings(): Omit<AttendanceSettings, "id" | "salon_id" | "created_at" | "updated_at"> {
    return {
        shift_start: "09:00",
        shift_end: "18:00",
        grace_minutes: 15,
        min_full_day_hours: 7,
        min_half_day_hours: 3.5,
        attendance_bonus: 0,
        commission_threshold_days: 0,
        active: false,
        threshold_hours: 2,
        half_day_deduction_amount: 0,
        staff_scope: "all",
        selected_staff_ids: [],
        require_checkin_for_visibility: false,
    };
}

// ── Service ────────────────────────────────────────────────────────────────────

// "1 hour 30 min" — same wording as the frontend's formatDurationHours.
function fmtDuration(hours: number): string {
    const total = Math.max(0, Math.round(hours * 60));
    const h = Math.floor(total / 60), m = total % 60;
    const parts: string[] = [];
    if (h > 0) parts.push(`${h} ${h === 1 ? "hour" : "hours"}`);
    if (m > 0 || h === 0) parts.push(`${m} min`);
    return parts.join(" ");
}

const fmtDayLong = (ymd: string) =>
    new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

// A staff member can't start a new attendance day while an earlier one still has a check-in and no check-out. Used by every way
// of checking in (manual, biometric / QR / GPS push, the staff app), so the rule is the same everywhere. Nothing is changed here:
// the caller gets a PREVIOUS_CHECKOUT_PENDING error carrying the open record so the admin can complete that check-out first.
export async function assertNoOpenPreviousSession(staffId: string, date: string): Promise<void> {
    const open = await attendanceRepository.findOpenSessionBefore(staffId, date);
    if (!open) return;
    throw new AppError(
        409,
        `You have an incomplete attendance record from ${fmtDayLong(open.date)}. Please complete the previous day's check-out before marking today's attendance.`,
        "PREVIOUS_CHECKOUT_PENDING",
        { attendance_id: open.id, staff_id: open.staff_id, staff_name: open.staff_name ?? "", date: open.date, check_in: open.check_in },
    );
}

/**
 * The coordinate fields of a TodayStaffRecord, read off one attendance row.
 *
 * NUMERIC arrives as a string, so every value goes through toCoordinate; a row
 * with no device position yields nulls throughout, distances included.
 */
const punchPositions = (rec: Attendance | null, salon: Position) => {
    const row = rec as (Attendance & Record<string, unknown>) | null;
    const checkIn = {
        latitude: toCoordinate(row?.check_in_latitude),
        longitude: toCoordinate(row?.check_in_longitude),
    };
    const checkOut = {
        latitude: toCoordinate(row?.check_out_latitude),
        longitude: toCoordinate(row?.check_out_longitude),
    };

    return {
        check_in_latitude: checkIn.latitude,
        check_in_longitude: checkIn.longitude,
        check_out_latitude: checkOut.latitude,
        check_out_longitude: checkOut.longitude,
        check_in_distance_m: distanceInMetres(checkIn, salon),
        check_out_distance_m: distanceInMetres(checkOut, salon),
    };
};

export const attendanceService = {

    // ── Settings ──────────────────────────────────────────────────────────────

    async getSettings(salonId: string): Promise<AttendanceSettings> {
        const existing = await attendanceRepository.getSettings(salonId);
        if (existing) return existing;
        // Return in-memory defaults without persisting
        return {
            id: "",
            salon_id: salonId,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...defaultSettings(),
        };
    },

    async updateSettings(salonId: string, data: UpdateSettingsBody): Promise<AttendanceSettings> {
        const clean = sanitizeSettingsUpdate(data);
        if (clean.require_checkin_for_visibility !== undefined && typeof clean.require_checkin_for_visibility !== "boolean")
            throw new AppError(400, "require_checkin_for_visibility must be true or false", "VALIDATION_ERROR");
        if (Object.keys(clean).length === 0)
            throw new AppError(400, "No fields provided to update", "VALIDATION_ERROR");
        const saved = await attendanceRepository.upsertSettings(salonId, clean);
        emitAttendanceUpdated(salonId);   // the "show only checked-in staff" switch changes who every open screen shows
        return saved;
    },

    // Who is in today, for the "show only checked-in staff" setting. Open to any
    // signed-in salon user — Calendar / Quick Sale users needn't hold the
    // attendance-rules permission just to be filtered by it. Staff with no row
    // today are simply absent from the list; callers treat that as not checked in.
    async getStaffPresence(salonId: string): Promise<StaffPresence> {
        const date = await todayInSalon(salonId);
        const [presence, breaks, shifts] = await Promise.all([
            loadStaffPresence(salonId, date),
            attendanceRepository.findActiveBreaks(salonId, date),
            attendanceRepository.findTodayShifts(salonId, date),
        ]);
        if (!presence) return { enabled: false, date, staff: [], breaks, shifts };
        return {
            enabled: true,
            date,
            staff: Array.from(presence, ([staff_id, state]) => ({ staff_id, state })),
            breaks,
            shifts,
        };
    },

    // ── Manager-driven breaks (Calendar staff menu) ───────────────────────────

    async startBreakForStaff(salonId: string, staffId: string, minutes: number, note?: string): Promise<Attendance> {
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 240) throw new AppError(400, "Break length must be between 1 and 240 minutes", "INVALID_BREAK");
        const date = await todayInSalon(salonId);
        const existing = await attendanceRepository.findByStaffAndDate(staffId, date);
        if (!existing?.check_in) throw new AppError(400, "Staff has not checked in yet", "NOT_CHECKED_IN");
        if (existing.check_out) throw new AppError(400, "Staff has already checked out", "ALREADY_CHECKED_OUT");
        if (existing.active_break) throw new AppError(409, "Staff is already on a break", "ALREADY_ON_BREAK");
        const now = new Date();
        const plannedEnd = new Date(now.getTime() + minutes * 60_000);
        const trimmed = typeof note === "string" ? note.trim().slice(0, 500) || null : null;

        // The database only accepts a break inside the attendance row's scheduled shift. A manager
        // check-in leaves that window empty, so fill it from the staff member's assigned schedule.
        let winStart = existing.scheduled_start ? new Date(existing.scheduled_start) : null;
        let winEnd = existing.scheduled_end ? new Date(existing.scheduled_end) : null;
        if (!winStart || !winEnd) {
            const tz = await getSalonTimezone(salonId);
            const win = shiftWindow(date, await attendanceRepository.findAssignedShift(staffId, date), tz);
            // No assigned hours today: fall back to check-in .. end of the salon day so a manager can
            // still record a break for someone who was checked in without a scheduled shift.
            const start = win?.start ?? new Date(existing.check_in!);
            const end = win?.end ?? zonedInstant(date, "23:59:59", tz);
            await attendanceRepository.setScheduledWindow(existing.id, start.toISOString(), end.toISOString());
            winStart = start; winEnd = end;
        }
        if (now < winStart || now >= winEnd) throw new AppError(400, "A break can only be taken during the scheduled shift.", "OUTSIDE_SHIFT");
        if (plannedEnd > winEnd) throw new AppError(400, "The break would end after the scheduled shift ends. Choose an earlier return time.", "BREAK_PAST_SHIFT");

        let brk;
        try {
            brk = await attendanceRepository.insertBreak(existing.id, now.toISOString(), plannedEnd.toISOString(), trimmed);
        } catch (err: any) {
            if (err?.code === "23505") throw new AppError(409, "Staff is already on a break", "ALREADY_ON_BREAK");
            throw err;
        }
        logger.info("attendance.breakStart", { salonId, staffId, date, minutes });
        void notifyAttendanceBreak(existing, brk, "start");
        return existing;
    },

    async endBreakForStaff(salonId: string, staffId: string): Promise<Attendance> {
        const date = await todayInSalon(salonId);
        const existing = await attendanceRepository.findByStaffAndDate(staffId, date);
        if (!existing?.active_break) throw new AppError(400, "Staff is not on a break", "NOT_ON_BREAK");
        const brk = await attendanceRepository.endActiveBreak(existing.id, new Date().toISOString());
        if (!brk) throw new AppError(409, "This break cannot be ended yet", "INVALID_RETURN");
        logger.info("attendance.breakEnd", { salonId, staffId, date });
        void notifyAttendanceBreak(existing, brk, "end");
        return existing;
    },

    /** Earlier days of this staff member that still have no check-out, oldest first (complete them in that order). */
    // The attendance day is derived from the check-in instant in the salon's timezone, exactly as checkIn() does. It must NOT be taken
    // from the saved row's `date` column: pg hands that back as a JS Date, and String(Date) is "Mon Nov 16 2026 ..." (not a date).
    async openPreviousSessions(salonId: string, staffId: string, checkIn: string) {
        const date = new Date(checkIn).toLocaleDateString("en-CA", { timeZone: await getSalonTimezone(salonId) });
        return attendanceRepository.findOpenSessionsBefore(staffId, date);
    },

    // ── Check In ──────────────────────────────────────────────────────────────

    async checkIn(salonId: string, body: CheckInBody, userId?: string): Promise<Attendance> {
        const { staff_id, check_in, note, location } = body;
        const checkInTs = check_in || new Date().toISOString();
        const date = new Date(checkInTs).toLocaleDateString("en-CA", { timeZone: await getSalonTimezone(salonId) });
        const existing = await attendanceRepository.findByStaffAndDate(staff_id, date);
        if (existing?.check_in) throw new AppError(409, "Attendance already has a check-in. Staff on break must check in through their own app.", "ALREADY_CHECKED_IN");
        // An unfinished EARLIER day never blocks today's check-in: today is saved first, and the caller then asks for the missing
        // check-out(s) (see attendanceService.openPreviousSessions / completeMissedCheckOut). Nothing of the earlier day is touched here.

        const onLeave = await attendanceRepository.hasApprovedLeave(staff_id, date);
        if (onLeave) throw new AppError(400, "Staff member is on approved leave today", "ON_LEAVE");

        // The server decides the status itself (own shift, salon time zone, grace and the owner's Half Day Rule). A status in the
        // request body is ignored, so every channel gives the same result for the same punch.
        const status = await statusForPunch(salonId, staff_id, date, { checkIn: checkInTs });

        const before = await snapshotDay(salonId, staff_id, date);
        const record = await attendanceRepository.upsertCheckIn({
            salonId, staffId: staff_id, date, checkIn: checkInTs, status, source: "manual", note,
            location: location?.trim() || undefined,
        });
        await logPunch({ salonId, staffId: staff_id, date, action: "check_in", source: "web", userId, before });
        logger.info("attendance.checkIn", { salonId, staffId: staff_id, date, status });
        void notifyAttendancePunch(record, "in");
        return record;
    },

    // ── Check Out ─────────────────────────────────────────────────────────────

    async checkOut(salonId: string, body: CheckOutBody, userId?: string): Promise<Attendance> {
        const { staff_id, check_out, note, location } = body;
        const checkOutTs = check_out || new Date().toISOString();
        const date = new Date(checkOutTs).toLocaleDateString("en-CA", { timeZone: await getSalonTimezone(salonId) });

        const existing = await attendanceRepository.findByStaffAndDate(staff_id, date);
        if (!existing) throw new AppError(400, "No check-in found for this staff today", "NOT_CHECKED_IN");
        if (!existing.check_in) throw new AppError(400, "Staff has not checked in yet", "NOT_CHECKED_IN");
        if (Date.parse(checkOutTs) <= Date.parse(existing.check_in)) throw new AppError(400, "You cannot check out before the check-in time. Select a time after check-in.", "INVALID_CHECKOUT");
        if (existing.check_out) throw new AppError(400, "Staff has already checked out", "ALREADY_CHECKED_OUT");

        if (existing.active_break) throw new AppError(409, "Finish the break before checkout", "ON_BREAK");
        const hours = attendanceActivity(existing, existing.breaks, new Date(checkOutTs)).total_worked_seconds / 3600;

        // Half day already decided at check-in time by the owner's Half Day Rule
        // takes precedence — don't let the duration-based calculation below
        // silently flip it back to present/absent once check-out is recorded.
        let status: AttendanceStatus = existing.status;
        if (status !== "half_day") {
            // Worked out again from THIS staff member's own shift (not the salon-wide one), so an on-time evening shift stays Present.
            status = await statusForPunch(salonId, staff_id, date, { checkIn: existing.check_in, checkOut: checkOutTs, workedHours: hours });
            // A Late mark given at check-in (manually or by rule) is kept; only too few hours can still turn the day into half day / absent.
            if (existing.status === "late" && status === "present") status = "late";
        }

        const before = await snapshotDay(salonId, staff_id, date);
        const record = await attendanceRepository.upsertCheckOut({
            salonId, staffId: staff_id, date, checkOut: checkOutTs, status, hoursWorked: hours, note,
            location: location?.trim() || undefined,
        });
        await logPunch({ salonId, staffId: staff_id, date, action: "check_out", source: "web", userId, before });
        logger.info("attendance.checkOut", { salonId, staffId: staff_id, date, status, hours });
        void notifyAttendancePunch(record, "out");
        return record;
    },

    // ── Complete a forgotten check-out ────────────────────────────────────────

    // Closes an earlier day that was left open (check-in, no check-out) with the check-out time the admin enters. It only fills
    // in the missing check-out: the check-in and the day's date are untouched, hours are recomputed from the real check-in /
    // check-out / breaks, and the status follows the same rule as a normal check-out. Never closes a day by itself.
    // A day that was left with an unfinished BREAK is never closed by ignoring that break: the caller must either give the time the break
    // really ended (fix.action "end" + fix.breakEnd) or say that no break was taken (fix.action "discard"). Without one of these the
    // ON_BREAK error stays, and carries the open break so the screen can ask for it.
    async completeMissedCheckOut(salonId: string, id: string, checkOutTs: string, note?: string, fix: { action?: "end" | "discard"; breakEnd?: string } = {}, userId?: string): Promise<Attendance> {
        const existing = await attendanceRepository.findById(id);
        if (!existing || existing.salon_id !== salonId) throw new AppError(404, "Attendance record not found", "NOT_FOUND");
        if (!existing.check_in) throw new AppError(400, "This day has no check-in to close.", "NOT_CHECKED_IN");
        if (existing.check_out) throw new AppError(409, "This day already has a check-out.", "ALREADY_CHECKED_OUT");

        const out = Date.parse(checkOutTs);
        if (!Number.isFinite(out)) throw new AppError(400, "check_out must be a valid date and time", "VALIDATION_ERROR");
        if (out <= Date.parse(existing.check_in)) throw new AppError(400, "You cannot check out before the check-in time. Select a time after check-in.", "INVALID_CHECKOUT");
        if (out > Date.now() + 60_000) throw new AppError(400, "The check-out time cannot be in the future.", "INVALID_CHECKOUT");
        // Overlap: the closed session must end before this staff member's next recorded check-in.
        const nextIn = await attendanceRepository.findNextCheckInAfter(existing.staff_id, String(existing.date).slice(0, 10));
        if (nextIn && out > Date.parse(nextIn)) {
            throw new AppError(409, "That check-out is later than this staff member's next check-in. Choose an earlier time.", "OVERLAPPING_SESSION");
        }

        // Breaks of THIS attendance day only (existing.breaks is read by attendance id). The check-out must come after every break that ended.
        const allBreaks: any[] = existing.breaks ?? [];
        const open = allBreaks.find(b => !b.actual_end) ?? null;
        const completed = allBreaks.filter(b => b.actual_end);
        const lastEnd = completed.reduce((m, b) => Math.max(m, Date.parse(b.actual_end)), 0);
        if (lastEnd && out <= lastEnd) throw new AppError(400, "Check-out must be after the last break ended.", "INVALID_CHECKOUT");

        let breaksAfter: any[] = completed;
        let breakAction: "end" | "discard" | null = null;
        if (open) {
            if (fix.action === "discard") {
                breakAction = "discard";
            } else if (fix.action === "end") {
                const be = Date.parse(fix.breakEnd ?? "");
                if (!Number.isFinite(be)) throw new AppError(400, "break_end must be a valid date and time", "VALIDATION_ERROR");
                if (be <= Date.parse(open.actual_start)) throw new AppError(400, "The break must end after it started.", "INVALID_BREAK");
                if (be >= out) throw new AppError(400, "The break must end before the check-out time.", "INVALID_BREAK");
                if (be > Date.now() + 60_000) throw new AppError(400, "The break end time cannot be in the future.", "INVALID_BREAK");
                breakAction = "end";
                breaksAfter = [...completed, { ...open, actual_end: fix.breakEnd }];
            } else {
                throw new AppError(409, "Finish the break before checkout", "ON_BREAK", { open_break: { id: open.id, actual_start: open.actual_start } });
            }
        } else if (fix.action) {
            throw new AppError(409, "There is no unfinished break to correct on this day.", "NO_OPEN_BREAK");
        }

        const hours = attendanceActivity(existing, breaksAfter, new Date(checkOutTs)).total_worked_seconds / 3600;
        let status: AttendanceStatus = existing.status;
        if (status !== "half_day") {
            status = await statusForPunch(salonId, existing.staff_id, String(existing.date).slice(0, 10), { checkIn: existing.check_in, checkOut: checkOutTs, workedHours: hours });
            if (existing.status === "late" && status === "present") status = "late";
        }
        const day = String(existing.date).slice(0, 10);
        const before = await snapshotDay(salonId, existing.staff_id, day);
        let record: Attendance | null;
        if (breakAction) {
            // Break correction + check-out in one transaction (see closeDayWithBreakFix).
            try {
                record = await attendanceRepository.closeDayWithBreakFix({
                    salonId, attendanceId: id, breakId: open.id, breakAction, breakEnd: fix.breakEnd, checkOut: checkOutTs, status, hoursWorked: hours, note,
                });
            } catch (err: any) {
                if (err?.appCode === "ALREADY_CHECKED_OUT") throw new AppError(409, "This day already has a check-out.", "ALREADY_CHECKED_OUT");
                if (err?.appCode === "BREAK_CHANGED") throw new AppError(409, "This break was changed meanwhile. Reload and try again.", "BREAK_CHANGED");
                const m = String(err?.message ?? "");
                // The database guards break history. A break saved without a scheduled shift cannot be edited, only removed.
                if (/scheduled shift/i.test(m)) throw new AppError(409, "This break was recorded without a scheduled shift, so its end time cannot be set. Choose \"No break was taken\" to remove it.", "BREAK_NOT_EDITABLE");
                if (/Overlapping|immutable|Finish the break|precedes|already/i.test(m)) throw new AppError(409, m, "BREAK_CONFLICT");
                throw err;
            }
            if (!record) throw new AppError(404, "Attendance record not found", "NOT_FOUND");
            logger.info("attendance.completeMissedCheckOut.breakFix", { salonId, attendanceId: id, staffId: existing.staff_id, breakAction, breakId: open.id });
        } else {
            record = await attendanceRepository.upsertCheckOut({
                salonId, staffId: existing.staff_id, date: String(existing.date).slice(0, 10), checkOut: checkOutTs, status, hoursWorked: hours, note,
            });
        }
        await logPunch({ salonId, staffId: existing.staff_id, date: day, action: "check_out", source: "previous_checkout", userId, before, breaksChanged: !!breakAction });
        logger.info("attendance.completeMissedCheckOut", { salonId, staffId: existing.staff_id, attendanceId: id, status, hours });
        emitAttendanceUpdated(salonId);
        return record;
    },

    // ── Device / Biometric Push ───────────────────────────────────────────────

    async push(salonId: string, body: PushAttendanceBody, userId?: string): Promise<Attendance> {
        const { staff_id, check_type, timestamp, source } = body;
        const ts = timestamp || new Date().toISOString();
        const date = new Date(ts).toLocaleDateString("en-CA", { timeZone: await getSalonTimezone(salonId) });

        const before = await snapshotDay(salonId, staff_id, date);
        const logged = async (record: Attendance, action: "check_in" | "check_out", via: PunchSource = "device") => {
            await logPunch({ salonId, staffId: staff_id, date, action, source: via, userId, before });
            return record;
        };

        if (check_type === "in") {
            const onLeave = await attendanceRepository.hasApprovedLeave(staff_id, date);
            if (onLeave) {
                const record = await attendanceRepository.upsert({
                    salonId, staffId: staff_id, date, status: "on_leave", source, checkIn: ts,
                });
                void notifyAttendancePunch(record, "in");
                return logged(record, "check_in");
            }
            const status = await statusForPunch(salonId, staff_id, date, { checkIn: ts });
            const record = await attendanceRepository.upsertCheckIn({ salonId, staffId: staff_id, date, checkIn: ts, status, source });
            void notifyAttendancePunch(record, "in");
            return logged(record, "check_in");
        }

        // check_type === "out"
        const existing = await attendanceRepository.findByStaffAndDate(staff_id, date);
        if (!existing || !existing.check_in) {
            // No check-in: upsert with check-out only, treat as present
            const record = await attendanceRepository.upsert({
                salonId, staffId: staff_id, date, status: "present", source, checkOut: ts,
            });
            void notifyAttendancePunch(record, "out");
            return logged(record, "check_out");
        }

        if (existing.active_break) throw new AppError(409, "Finish the break before checkout", "ON_BREAK");
        const hours = attendanceActivity(existing, existing.breaks, new Date(ts)).total_worked_seconds / 3600;
        const status = await statusForPunch(salonId, staff_id, date, { checkIn: existing.check_in, checkOut: ts, workedHours: hours });
        const record = await attendanceRepository.upsertCheckOut({
            salonId, staffId: staff_id, date, checkOut: ts, status, hoursWorked: hours,
        });
        void notifyAttendancePunch(record, "out");
        return logged(record, "check_out");
    },

    // ── Manual Mark ───────────────────────────────────────────────────────────

    async manualMark(salonId: string, body: ManualMarkBody): Promise<Attendance> {
        const { staff_id, date, status, check_in, check_out, note } = body;
        const existing = await attendanceRepository.findByStaffAndDate(staff_id, date);
        if (existing?.break_count) throw new AppError(409, "Use the attendance activity history for this day; its punches cannot be overwritten.", "HAS_BREAK_HISTORY");
        if (check_in && check_out && Date.parse(check_out) <= Date.parse(check_in)) {
            throw new AppError(400, "You cannot check out before the check-in time. Select a time after check-in.", "INVALID_CHECKOUT");
        }
        let hoursWorked: number | undefined;
        if (check_in && check_out) {
            hoursWorked = hoursFromTimestamps(check_in, check_out);
        }
        const saved = await attendanceRepository.manualUpsert({
            salonId, staffId: staff_id, date, status, checkIn: check_in, checkOut: check_out, hoursWorked, note,
        });
        emitAttendanceUpdated(salonId);
        return saved;
    },

    // ── Edit existing record ──────────────────────────────────────────────────

    async updateRecord(id: string, patch: UpdateAttendanceBody, editor: string, team: boolean, audit?: { reason?: string | null; via?: string }): Promise<Attendance> {
        const existing = await attendanceRepository.findById(id);
        if (!existing) throw new AppError(404, "Attendance record not found", "NOT_FOUND");
        // The web Edit dialog always resends the current punches at minute
        // precision, so a punch only counts as changed when its minute differs.
        const changed = (next: string | undefined, current: string | null | undefined) =>
            next !== undefined && (!current || Math.floor(Date.parse(next) / 60_000) !== Math.floor(Date.parse(current) / 60_000));
        for (const value of [patch.check_in, patch.check_out]) {
            if (value !== undefined && (typeof value !== "string" || !Number.isFinite(Date.parse(value)))) throw new AppError(400, "Invalid attendance time", "INVALID_TIME");
        }
        const checkInChanged  = changed(patch.check_in, existing.check_in);
        const checkOutChanged = changed(patch.check_out, existing.check_out);
        if (!team && existing.break_count && (checkInChanged || checkOutChanged)) throw new AppError(409, "Punch edits cannot overwrite break history.", "HAS_BREAK_HISTORY");

        const checkIn  = checkInChanged  ? patch.check_in  : existing.check_in  ?? undefined;
        const checkOut = checkOutChanged ? patch.check_out : existing.check_out ?? undefined;
        if (checkOut && !checkIn) throw new AppError(400, "Enter a check-in before check-out", "INVALID_CHECKOUT");
        if (checkIn && checkOut && Date.parse(checkOut) <= Date.parse(checkIn)) {
            throw new AppError(400, "You cannot check out before the check-in time. Select a time after check-in.", "INVALID_CHECKOUT");
        }

        // Unchanged punches are not rewritten, so their stored seconds survive.
        const finalPatch: UpdateAttendanceBody = {};
        if (patch.status !== undefined) finalPatch.status = patch.status;
        if (patch.note !== undefined) finalPatch.note = patch.note;
        if (checkInChanged) finalPatch.check_in = patch.check_in;
        if (checkOutChanged) finalPatch.check_out = patch.check_out;
        // Recalculate only when a punch actually moved and no status was chosen:
        // a note-only edit must not override the stored (break-aware, or Half
        // Day Rule) status. Punch edits are refused above when breaks exist, so
        // gross hours equal worked hours here.
        if (patch.status === undefined && (checkInChanged || checkOutChanged) && checkIn && checkOut) {
            const netHours = hoursFromTimestamps(checkIn, checkOut) - (existing.total_break_seconds ?? 0) / 3600;
            finalPatch.status = await statusForPunch(existing.salon_id, existing.staff_id, String(existing.date).slice(0, 10), { checkIn, checkOut, workedHours: netHours });
        }
        const saved = await attendanceRepository.updateById(existing, finalPatch, editor, team, audit);
        emitAttendanceUpdated(existing.salon_id);
        return saved;
    },

    // ── Today dashboard ───────────────────────────────────────────────────────

    async getToday(salonId: string, dateParam?: string): Promise<{
        summary: DailySummary;
        staff: TodayStaffRecord[];
    }> {
        const date = dateParam || await todayInSalon(salonId);
        const dayOfWeek = new Date(date + "T12:00:00").getDay(); // 0=Sun…6=Sat, noon avoids DST edge cases

        const [allStaff, records, counts, scheduledMap, salonPosition] = await Promise.all([
            attendanceRepository.getActiveSalonStaff(salonId),
            attendanceRepository.findBySalonAndDate(salonId, date),
            attendanceRepository.getDailySummaryCounts(salonId, date),
            attendanceRepository.getScheduledHoursForStaff(salonId, date, dayOfWeek),
            getSalonPosition(salonId),
        ]);

        const recordMap = new Map(records.map(r => [r.staff_id, r]));
        // Earlier days still missing a check-out, per staff (oldest first): lets the screen keep offering "complete previous check-out"
        // after a refresh, without blocking anything.
        const openBefore = await attendanceRepository.findOpenSessionsBySalonBefore(salonId, date);
        const openByStaff = new Map<string, { attendance_id: string; date: string; check_in: string }[]>();
        for (const o of openBefore) {
            const list = openByStaff.get(o.staff_id) ?? [];
            list.push({ attendance_id: o.attendance_id, date: o.date, check_in: o.check_in });
            openByStaff.set(o.staff_id, list);
        }

        const staff: TodayStaffRecord[] = allStaff.map(s => {
            const rec = recordMap.get(s.id);
            return {
                ...attendanceActivity(rec ?? null, rec?.breaks),
                staff_id: s.id,
                staff_name: s.full_name,
                staff_role: s.role,
                status: rec ? rec.status : "not_marked",
                check_in: rec?.check_in ?? null,
                check_out: rec?.check_out ?? null,
                check_in_location: (rec as Attendance & { check_in_location?: string | null })?.check_in_location ?? null,
                check_out_location: (rec as Attendance & { check_out_location?: string | null })?.check_out_location ?? null,
                ...punchPositions(rec ?? null, salonPosition),
                hours_worked: rec?.hours_worked ?? null,
                scheduled_hours: scheduledMap.get(s.id)?.scheduled_hours ?? null,
                shift_start: scheduledMap.get(s.id)?.shift_start ?? null,
                is_off_day: scheduledMap.get(s.id)?.is_off ?? false,
                attendance_id: rec?.id ?? null,
                previous_incomplete: openByStaff.get(s.id) ?? [],
            };
        });

        const summary: DailySummary = {
            date,
            present:     counts.present,
            absent:      counts.absent,
            late:        counts.late,
            on_leave:    counts.on_leave,
            half_day:    counts.half_day,
            total_staff: allStaff.length,
        };

        return { summary, staff };
    },

    // ── Single staff, date range (Staff History page) ───────────────────────────

    async getForStaff(staffId: string, filters: {
        startDate?: string; endDate?: string; status?: string; page?: number; limit?: number;
    } = {}) {
        return attendanceRepository.findByStaffAndDateRange(staffId, filters);
    },

    // ── Monthly grid ─────────────────────────────────────────────────────────

    async getMonthly(salonId: string, year: number, month: number): Promise<{
        staff: { id: string; full_name: string; role: string }[];
        records: Attendance[];
    }> {
        const [allStaff, records] = await Promise.all([
            attendanceRepository.getActiveSalonStaff(salonId),
            attendanceRepository.findBySalonAndMonth(salonId, year, month),
        ]);
        return { staff: allStaff, records };
    },

    // ── Date-range view ──────────────────────────────────────────────────────

    async getRange(salonId: string, startDate: string, endDate: string): Promise<{
        staff: { id: string; full_name: string; role: string }[];
        records: Attendance[];
    }> {
        const [allStaff, records, leaveDates] = await Promise.all([
            attendanceRepository.getActiveSalonStaff(salonId),
            attendanceRepository.findBySalonAndRange(salonId, startDate, endDate),
            attendanceRepository.findApprovedLeaveDatesInRange(salonId, startDate, endDate),
        ]);

        // "staff_id|date" lookup so hours_worked can be zeroed for approved
        // leave days without a per-row query — the report must never count a
        // leave day's hours, even for a row that also carries a stray
        // check-in/check-out (e.g. leave approved after a partial clock-in).
        const leaveSet = new Set(leaveDates.map((l) => `${l.staff_id}|${l.date}`));
        const annotated = records.map((r) => {
            const onLeave = leaveSet.has(`${r.staff_id}|${r.date}`);
            return onLeave
                ? { ...r, on_approved_leave: true, hours_worked: 0 }
                : { ...r, on_approved_leave: false };
        });

        return { staff: allStaff, records: annotated };
    },

    // ── Daily summary counts ─────────────────────────────────────────────────

    async getDailySummary(salonId: string, date: string): Promise<DailySummary> {
        const [counts, staff] = await Promise.all([
            attendanceRepository.getDailySummaryCounts(salonId, date),
            attendanceRepository.getActiveSalonStaff(salonId),
        ]);
        return {
            date,
            ...counts,
            total_staff: staff.length,
        };
    },

    // ── CSV Export ────────────────────────────────────────────────────────────

    async exportCSV(salonId: string, year: number, month: number): Promise<{ buffer: Buffer; filename: string }> {
        const records = await attendanceRepository.getMonthlyForExport(salonId, year, month);
        const tz = await getSalonTimezone(salonId);
        const locale = await getSalonDateLocale(salonId);

        const headers = ["Date", "Staff Name", "Role", "Status", "Check In", "Check Out", "Break Time", "Actual Working Hours", "Source", "Note"];
        const rows = records.map(r => [
            r.date,
            r.staff_name ?? "",
            r.staff_role ?? "",
            r.status,
            r.check_in  ? new Date(r.check_in).toLocaleString(locale, { timeZone: tz })  : "",
            r.check_out ? new Date(r.check_out).toLocaleString(locale, { timeZone: tz }) : "",
            fmtDuration(Number((r as any).break_seconds ?? 0) / 3600),
            r.hours_worked != null ? fmtDuration(Number(r.hours_worked)) : "",
            r.source,
            r.note ?? "",
        ]);

        const csvLines = [headers.join(","), ...rows.map(r => r.map(v => `"${v}"`).join(","))];
        const monthStr = String(month).padStart(2, "0");

        return {
            buffer: Buffer.from(csvLines.join("\n"), "utf-8"),
            filename: `attendance_${year}_${monthStr}.csv`,
        };
    },
};
