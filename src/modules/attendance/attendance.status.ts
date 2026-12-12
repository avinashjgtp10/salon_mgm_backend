import type { AttendanceSettings, AttendanceStatus } from "./attendance.types";

// ONE rule decides a day's status, whichever way the punch arrives (web, staff app, device push, report, payroll).
// It is pure on purpose: callers look up the staff member's own shift start (see resolveShiftStart in attendance.service.ts)
// and pass it in as a real instant, so nothing here depends on the server's or the salon's time zone.

export type StatusRuleSettings = Pick<
    AttendanceSettings,
    "grace_minutes" | "min_full_day_hours" | "min_half_day_hours" | "active" | "threshold_hours" | "staff_scope" | "selected_staff_ids"
>;

export interface StatusInput {
    checkIn: string | Date;
    checkOut?: string | Date | null;
    /** Net worked hours (breaks already taken off). Worked out from the two punches when left out. */
    workedHours?: number;
    /** The instant this staff member's shift starts that day. null = no shift to be late for (for example a day off). */
    shiftStart: Date | null;
    settings: StatusRuleSettings;
    staffId?: string;
}

export function lateMinutes(checkIn: string | Date, shiftStart: Date | null): number {
    if (!shiftStart) return 0;
    const diff = new Date(checkIn).getTime() - shiftStart.getTime();
    if (!Number.isFinite(diff)) return 0;
    return Math.max(0, Math.floor(diff / 60_000));
}

// The owner's Half Day Rule (Attendance Rules): a check-in this many hours or more after the shift start is a Half Day.
function halfDayRuleHits(settings: StatusRuleSettings, staffId: string | undefined, late: number): boolean {
    if (!settings.active) return false;
    if (settings.staff_scope === "selected") {
        const ids = Array.isArray(settings.selected_staff_ids) ? settings.selected_staff_ids.map(String) : [];
        if (!staffId || !ids.includes(String(staffId))) return false;
    }
    return late >= Math.round(Number(settings.threshold_hours) * 60);
}

export function calcStatus(input: StatusInput): AttendanceStatus {
    const { checkIn, checkOut, workedHours, shiftStart, settings, staffId } = input;
    const late = lateMinutes(checkIn, shiftStart);
    const isLate = late > Number(settings.grace_minutes);

    if (!checkOut) {
        if (halfDayRuleHits(settings, staffId, late)) return "half_day";
        return isLate ? "late" : "present";
    }

    const hours = workedHours ?? Math.max(0, (new Date(checkOut).getTime() - new Date(checkIn).getTime()) / 3_600_000);

    if (hours < Number(settings.min_half_day_hours)) return "absent";
    if (hours < Number(settings.min_full_day_hours)) return "half_day";
    if (halfDayRuleHits(settings, staffId, late)) return "half_day";
    return isLate ? "late" : "present";
}
