import type { attendanceActivity } from "./attendance.activity";
export type AttendanceStatus = 'present' | 'absent' | 'half_day' | 'late' | 'on_leave';
export type AttendanceSource = 'manual' | 'biometric' | 'qr' | 'gps' | 'appointment';

export type Attendance = Partial<ReturnType<typeof attendanceActivity>> & {
    id: string;
    salon_id: string;
    staff_id: string;
    date: string;            // YYYY-MM-DD
    status: AttendanceStatus;
    edited?: boolean;          // true when an owner or approved correction changed the punches
    check_in: string | null;   // ISO timestamp
    check_in_location: string | null;
    check_out_location: string | null;
    // Where the device actually was, as sent by the app on each punch. Null on
    // records made before the coordinates were stored, and on attendance a
    // manager marked by hand - there is no device position for those.
    check_in_latitude: number | null;
    check_in_longitude: number | null;
    check_out_latitude: number | null;
    check_out_longitude: number | null;
    check_out: string | null;  // ISO timestamp
    hours_worked: number | null;
    source: AttendanceSource;
    note: string | null;
    // Human-readable place name captured on the staff member's device at the
    // moment of the punch (e.g. "Lakme Salon, Baramati").
    //
    // This label used to be the only thing kept, on the reasoning that the
    // device should resolve the position and the server need not store it.
    // That was wrong twice over: the device geocoder is often slow or silent,
    // so the label frequently held bare coordinates anyway, and a free-text
    // label cannot be checked against anything. The coordinates above are now
    // stored alongside it, and the label is treated as a convenience.
    // Legacy location is retained only for compatibility with older records.
    location?: string | null;
    created_at: string;
    updated_at: string;
    // joined
    staff_name?: string | null;
    staff_role?: string | null;
    // Set by getRange only — true when this date falls inside an approved
    // staff_leaves entry for this staff member. hours_worked is zeroed out
    // for these rows so leave days never inflate worked-hours totals, even
    // if the row also happens to carry a stray check-in/check-out (e.g. a
    // half-day leave with a partial clock-in before it was approved).
    on_approved_leave?: boolean;
};

/**
 * What the app reports about where a punch happened.
 *
 * `location` is the device's own label for the position and may be absent or
 * may itself be coordinates; the numbers are what can be measured.
 */
export type PunchPosition = {
    location: string | null;
    latitude: number | null;
    longitude: number | null;
};

export type AttendanceSettings = {
    id: string;
    salon_id: string;
    shift_start: string;              // "HH:MM"
    shift_end: string;                // "HH:MM"
    grace_minutes: number;
    min_full_day_hours: number;
    min_half_day_hours: number;
    attendance_bonus: number;
    commission_threshold_days: number;
    active: boolean;             // Half Day Rule enabled
    threshold_hours: number;     // late-by-more-than-this = half_day
    half_day_deduction_amount: number;   // fixed amount; 0 falls back to half of per-day salary
    staff_scope: "all" | "selected";     // who the Half Day Rule applies to
    selected_staff_ids: string[];        // only meaningful when staff_scope = "selected"
    // When true, staff who haven't checked in today are hidden from the
    // Calendar, Quick Sale stylist picker and today's online-booking slots.
    require_checkin_for_visibility?: boolean;
    created_at: string;
    updated_at: string;
};

export type CheckInBody = {
    staff_id: string;
    check_in?: string;   // ISO timestamp; defaults to NOW()
    status?: AttendanceStatus; // caller-supplied status (e.g. frontend's owner-configured Half Day Rule); falls back to server-side calc if omitted/invalid
    note?: string;
    location?: string;   // device-resolved place name, e.g. "Lakme Salon, Baramati"
};

export type CheckOutBody = {
    staff_id: string;
    check_out?: string;  // ISO timestamp; defaults to NOW()
    note?: string;
    location?: string;   // device-resolved place name, e.g. "Lakme Salon, Baramati"
};

export type PushAttendanceBody = {
    staff_id: string;
    check_type: 'in' | 'out';
    timestamp?: string;
    source: 'biometric' | 'qr' | 'gps';
};

export type ManualMarkBody = {
    staff_id: string;
    date: string;          // YYYY-MM-DD
    status: AttendanceStatus;
    check_in?: string;
    check_out?: string;
    note?: string;
};

export type UpdateAttendanceBody = {
    status?: AttendanceStatus;
    check_in?: string;
    check_out?: string;
    note?: string;
};

export type UpdateSettingsBody = {
    shift_start?: string;
    shift_end?: string;
    grace_minutes?: number;
    min_full_day_hours?: number;
    min_half_day_hours?: number;
    attendance_bonus?: number;
    commission_threshold_days?: number;
    active?: boolean;
    threshold_hours?: number;
    half_day_deduction_amount?: number;
    staff_scope?: "all" | "selected";
    selected_staff_ids?: string[];
    require_checkin_for_visibility?: boolean;
};

export type StaffPresenceState = 'checked_in' | 'checked_out' | 'not_checked_in' | 'on_break';

export type StaffPresence = {
    enabled: boolean;
    date: string;   // YYYY-MM-DD, salon-local "today"
    staff: { staff_id: string; state: StaffPresenceState }[];
    // Everyone on a break right now, regardless of the check-in-visibility
    // setting — the Calendar warns before booking someone who is on break.
    breaks: { staff_id: string; since: string; until: string }[];
    // Today's punch-in and assigned shift end per working staff member (feeds the Calendar shift timer).
    shifts: { staff_id: string; check_in: string; shift_end: string | null; break_seconds: number }[];
};

export type DailySummary = {
    date: string;
    present: number;
    absent: number;
    late: number;
    on_leave: number;
    half_day: number;
    total_staff: number;
};

export type TodayStaffRecord = Partial<ReturnType<typeof attendanceActivity>> & {
    staff_id: string;
    staff_name: string;
    staff_role: string;
    status: AttendanceStatus | 'not_marked';
    check_in: string | null;
    check_in_location: string | null;
    check_out_location: string | null;
    check_in_latitude: number | null;
    check_in_longitude: number | null;
    check_out_latitude: number | null;
    check_out_longitude: number | null;
    // Metres between the check-in coordinates and the salon's own position.
    // Null when either side has no coordinates, which is the honest answer:
    // an absent distance is not a distance of zero.
    check_in_distance_m: number | null;
    check_out_distance_m: number | null;
    check_out: string | null;
    hours_worked: number | null;
    scheduled_hours: number | null;
    /** The staff schedule marks this date as a day off (weekly off or a one-day change). Not a leave. */
    is_off_day?: boolean;
    // Start of the day's scheduled shift as "HH:MM", or null when none is scheduled.
    shift_start: string | null;
    attendance_id: string | null;
    // Earlier days still missing a check-out (oldest first); never blocks today.
    previous_incomplete?: { attendance_id: string; date: string; check_in: string; open_break?: { id: string; actual_start: string } | null }[];
};
