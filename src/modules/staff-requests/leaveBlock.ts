import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { getSalonTimezone } from "../../config/salonTimezone";
import { salonDate } from "../attendance/staffAttendance.rules";

// A staff member on approved full-day leave cannot be booked that day (QA P2-06). Half-day leave does not block the whole day.
const UNDEFINED_COLUMN = "42703";
const UNDEFINED_TABLE = "42P01";

/** Staff ids (of those given) who are on approved full-day leave on `dateStr` (YYYY-MM-DD). */
export async function staffOnLeave(staffIds: string[], dateStr: string): Promise<string[]> {
    const ids = [...new Set(staffIds.filter(Boolean))];
    if (!ids.length) return [];
    try {
        const { rows } = await pool.query(
            `SELECT DISTINCT staff_id::text AS staff_id FROM staff_leaves
             WHERE staff_id = ANY($1::uuid[]) AND status = 'approved' AND COALESCE(day_part, 'full') = 'full'
               AND start_date::date <= $2::date AND end_date::date >= $2::date`, [ids, dateStr]);
        return rows.map((r) => r.staff_id);
    } catch (e: any) {
        if (e?.code === UNDEFINED_COLUMN || e?.code === UNDEFINED_TABLE) return [];   // Phase 2 SQL not run yet
        throw e;
    }
}

/** True when the salon has a holiday on this date (QA P3-11). Booking is blocked and nobody is marked Absent. */
export async function isSalonHoliday(salonId: string, dateStr: string): Promise<boolean> {
    try {
        const { rows } = await pool.query(`SELECT 1 FROM salon_holidays WHERE salon_id = $1 AND date = $2::date LIMIT 1`, [salonId, dateStr]);
        return rows.length > 0;
    } catch (e: any) {
        if (e?.code === UNDEFINED_TABLE) return false;      // Phase 3 SQL not run yet
        throw e;
    }
}

export async function assertNotOnLeave(salonId: string, staffIds: Array<string | null | undefined>, scheduledAt: string) {
    const when = new Date(scheduledAt);
    if (Number.isNaN(when.getTime())) return;
    const dateStr = salonDate(when, await getSalonTimezone(salonId));
    if (await isSalonHoliday(salonId, dateStr)) throw new AppError(409, "The salon is closed for a holiday on that day.", "SALON_HOLIDAY");
    const off = await staffOnLeave(staffIds.filter((s): s is string => !!s), dateStr);
    if (off.length) throw new AppError(409, "This staff member is on approved leave on that day.", "STAFF_ON_LEAVE");
}
