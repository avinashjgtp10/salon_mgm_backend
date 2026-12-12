import { AppError } from "../../middleware/error.middleware";
import { attendanceActivity } from "./attendance.activity";
import pool, { safeQuery } from "../../config/database";
import {
    Attendance,
    AttendanceSettings,
    UpdateAttendanceBody,
    UpdateSettingsBody,
    AttendanceStatus,
    AttendanceSource,
} from "./attendance.types";

// node-postgres already parses a jsonb column back into a JS array on its own —
// this only guards the rare case a driver/pool config returns it as a raw
// string instead, so a malformed/legacy row can't crash callers expecting
// AttendanceSettings.selected_staff_ids to already be an array.
function deserializeSettings(row: any): AttendanceSettings {
    if (typeof row.selected_staff_ids === "string") {
        try {
            row.selected_staff_ids = JSON.parse(row.selected_staff_ids);
        } catch {
            row.selected_staff_ids = [];
        }
    }
    return row;
}

// pg parses a DATE column into a JS Date at *local* midnight; serialised to JSON
// that becomes the previous day in UTC (IST midnight = 18:30Z the day before),
// so every consumer that did slice(0,10) showed the wrong date. Normalise to the
// plain calendar day using the same local fields pg used to build the Date.
function toDateOnly(value: unknown): string {
    if (value instanceof Date && !isNaN(value.getTime())) {
        const p = (n: number) => String(n).padStart(2, "0");
        return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
    }
    return typeof value === "string" ? value.slice(0, 10) : (value as any);
}

async function withActivity<T extends Attendance>(rows: T[]): Promise<T[]> {
    if (!rows.length) return rows;
    const result = await pool.query("SELECT * FROM attendance_breaks WHERE attendance_id = ANY($1::uuid[]) ORDER BY actual_start", [rows.map(row => row.id)]);
    const now = new Date();
    return rows.map(row => {
      const activity = attendanceActivity(row, result.rows.filter(item => item.attendance_id === row.id), now);
      return { ...row, ...activity, date: toDateOnly(row.date), hours_worked: row.check_in ? Number((activity.total_worked_seconds / 3600).toFixed(2)) : row.hours_worked };
    });
}

export const attendanceRepository = {

    // ── Settings ──────────────────────────────────────────────────────────────

    async getSettings(salonId: string): Promise<AttendanceSettings | null> {
        const { rows } = await pool.query(
            `SELECT * FROM attendance_settings WHERE salon_id = $1`,
            [salonId]
        );
        return rows[0] ? deserializeSettings(rows[0]) : null;
    },

    // Read on the public booking path and on every Calendar load, so it must
    // never take them down: a database that hasn't run
    // add_attendance_checkin_visibility.sql yet (no column, or no
    // attendance_settings table at all) simply means the feature is off.
    // Open breaks (no actual_end yet) on the given day: when each started and when the
    // staff member said they would be back.
    async findActiveBreaks(salonId: string, date: string): Promise<{ staff_id: string; since: string; until: string }[]> {
        const { rows } = await pool.query(
            `SELECT a.staff_id, b.actual_start AS since, b.planned_end AS until
             FROM attendance_breaks b
             JOIN attendance a ON a.id = b.attendance_id
             WHERE a.salon_id = $1 AND a.date = $2::date AND b.actual_end IS NULL`,
            [salonId, date]
        );
        return rows.map((r: any) => ({ staff_id: String(r.staff_id), since: new Date(r.since).toISOString(), until: new Date(r.until).toISOString() }));
    },

    async findTodayShifts(salonId: string, date: string): Promise<{ staff_id: string; check_in: string; shift_end: string | null; break_seconds: number }[]> {
        try {
            const { rows } = await pool.query(
                `SELECT a.staff_id, a.check_in, a.scheduled_end,
                        COALESCE((SELECT SUM(EXTRACT(EPOCH FROM (b.actual_end - b.actual_start))) FROM attendance_breaks b
                                  WHERE b.attendance_id = a.id AND b.actual_end IS NOT NULL), 0) AS break_seconds
                 FROM attendance a
                 WHERE a.salon_id = $1 AND a.date = $2::date AND a.check_in IS NOT NULL AND a.check_out IS NULL`,
                [salonId, date]
            );
            return rows.map((r: any) => ({ staff_id: String(r.staff_id), check_in: new Date(r.check_in).toISOString(), shift_end: r.scheduled_end ? new Date(r.scheduled_end).toISOString() : null, break_seconds: Math.round(Number(r.break_seconds) || 0) }));
        } catch (err: any) {
            if (err?.code === "42703" || err?.code === "42P01") return [];   // scheduled_end / attendance_breaks not migrated yet
            throw err;
        }
    },

    async findAssignedShift(staffId: string, date: string): Promise<{ start_time: string | null; end_time: string | null; is_available: boolean } | null> {
        const { rows } = await pool.query(
            `SELECT start_time::text, end_time::text, is_available FROM staff_schedules
             WHERE staff_id = $1 AND (date = $2::date OR (date IS NULL AND day_of_week = EXTRACT(DOW FROM $2::date)))
             ORDER BY date NULLS LAST LIMIT 1`,
            [staffId, date]
        );
        return rows[0] ?? null;
    },

    async setScheduledWindow(attendanceId: string, start: string, end: string): Promise<void> {
        await pool.query(
            `UPDATE attendance SET scheduled_start = $2, scheduled_end = $3, updated_at = NOW()
             WHERE id = $1 AND scheduled_start IS NULL AND scheduled_end IS NULL`,
            [attendanceId, start, end]
        );
    },

    async insertBreak(attendanceId: string, plannedStart: string, plannedEnd: string, note: string | null): Promise<any> {
        const { rows } = await pool.query(
            `INSERT INTO attendance_breaks (attendance_id, request_id, planned_start, planned_end, actual_start, note)
             VALUES ($1, gen_random_uuid()::text, $2, $3, $2, $4) RETURNING *`,
            [attendanceId, plannedStart, plannedEnd, note]
        );
        return rows[0];
    },

    async endActiveBreak(attendanceId: string, at: string): Promise<any | null> {
        const { rows } = await pool.query(
            `UPDATE attendance_breaks SET actual_end = $2, updated_at = NOW()
             WHERE attendance_id = $1 AND actual_end IS NULL AND actual_start < $2 RETURNING *`,
            [attendanceId, at]
        );
        return rows[0] ?? null;
    },

    async isCheckinVisibilityEnabled(salonId: string): Promise<boolean> {
        try {
            const { rows } = await pool.query(
                `SELECT require_checkin_for_visibility AS enabled FROM attendance_settings WHERE salon_id = $1`,
                [salonId]
            );
            return rows[0]?.enabled === true;
        } catch (err: any) {
            if (err?.code === "42703" || err?.code === "42P01") return false;
            throw err;
        }
    },

    async upsertSettings(salonId: string, data: UpdateSettingsBody): Promise<AttendanceSettings> {
        const keys = Object.keys(data) as (keyof UpdateSettingsBody)[];
        const setParts = keys.map((k, i) => `${String(k)} = $${i + 2}`);
        // selected_staff_ids is a JSONB column — pg's default array binding
        // builds a Postgres array literal ('{a,b}'), not JSON, and would fail
        // against a jsonb column, so it needs an explicit JSON.stringify here.
        const values: any[] = [salonId, ...keys.map(k =>
            k === "selected_staff_ids" ? JSON.stringify((data as any)[k]) : (data as any)[k]
        )];

        const { rows } = await pool.query(
            `INSERT INTO attendance_settings (salon_id, ${keys.join(", ")})
             VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")})
             ON CONFLICT (salon_id) DO UPDATE
             SET ${setParts.join(", ")}, updated_at = NOW()
             RETURNING *`,
            values
        );
        return deserializeSettings(rows[0]);
    },

    // ── Single record lookup ──────────────────────────────────────────────────

    async findByStaffAndDate(staffId: string, date: string): Promise<Attendance | null> {
        const { rows } = await pool.query(
            `SELECT a.*,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(st.designation, '') AS staff_role,
                    EXISTS (SELECT 1 FROM attendance_time_edits te WHERE te.attendance_id = a.id) AS edited
             FROM attendance a
             JOIN staff st ON st.id = a.staff_id
             WHERE a.staff_id = $1 AND a.date = $2::date`,
            [staffId, date]
        );
        return rows[0] ? (await withActivity(rows))[0] : null;
    },

    // The staff member's oldest attendance day before `beforeDate` that has a check-in but never got a check-out (a forgotten
    // check-out). Rows are never touched here: this only reads.
    async findOpenSessionBefore(staffId: string, beforeDate: string): Promise<Attendance | null> {
        const { rows } = await pool.query(
            `SELECT a.*, a.date::text AS date,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(st.designation, '') AS staff_role
             FROM attendance a
             JOIN staff st ON st.id = a.staff_id
             WHERE a.staff_id = $1 AND a.date < $2::date AND a.check_in IS NOT NULL AND a.check_out IS NULL
             ORDER BY a.date ASC LIMIT 1`,
            [staffId, beforeDate]
        );
        return rows[0] ? (await withActivity(rows))[0] : null;
    },

    // Every earlier day of this staff member that still has a check-in and no check-out, oldest first (read-only).
    async findOpenSessionsBefore(staffId: string, beforeDate: string): Promise<{ attendance_id: string; staff_id: string; staff_name: string; date: string; check_in: string; open_break: { id: string; actual_start: string } | null }[]> {
        const { rows } = await pool.query(
            `SELECT a.id AS attendance_id, a.staff_id, a.date::text AS date,
                    to_char(a.check_in AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS check_in,
                    (SELECT json_build_object('id', b.id, 'actual_start', to_char(b.actual_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                       FROM attendance_breaks b WHERE b.attendance_id = a.id AND b.actual_end IS NULL LIMIT 1) AS open_break,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name
             FROM attendance a JOIN staff st ON st.id = a.staff_id
             WHERE a.staff_id = $1 AND a.date < $2::date AND a.check_in IS NOT NULL AND a.check_out IS NULL
             ORDER BY a.date ASC`,
            [staffId, beforeDate]
        );
        return rows;
    },

    // Same, for every staff member of a salon at once (the attendance list flags rows that still have an unfinished earlier day).
    async findOpenSessionsBySalonBefore(salonId: string, beforeDate: string): Promise<{ attendance_id: string; staff_id: string; date: string; check_in: string; open_break: { id: string; actual_start: string } | null }[]> {
        const { rows } = await pool.query(
            `SELECT a.id AS attendance_id, a.staff_id, a.date::text AS date,
                    to_char(a.check_in AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS check_in,
                    (SELECT json_build_object('id', b.id, 'actual_start', to_char(b.actual_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                       FROM attendance_breaks b WHERE b.attendance_id = a.id AND b.actual_end IS NULL LIMIT 1) AS open_break
             FROM attendance a
             WHERE a.salon_id = $1 AND a.date < $2::date AND a.check_in IS NOT NULL AND a.check_out IS NULL
             ORDER BY a.date ASC`,
            [salonId, beforeDate]
        );
        return rows;
    },

    // The staff member's next check-in after `afterDate`, so a late check-out can't run into it (overlapping sessions).
    async findNextCheckInAfter(staffId: string, afterDate: string): Promise<string | null> {
        const { rows } = await pool.query(
            `SELECT check_in FROM attendance WHERE staff_id = $1 AND date > $2::date AND check_in IS NOT NULL ORDER BY date ASC LIMIT 1`,
            [staffId, afterDate]
        );
        return rows[0]?.check_in ?? null;
    },

    // ── Single staff, date range (for Staff History Attendance tab / Timeline) ──
    async findByStaffAndDateRange(staffId: string, filters: {
        startDate?: string; endDate?: string; status?: string; page?: number; limit?: number;
    } = {}): Promise<{ items: Attendance[]; pagination: { total: number; page: number; limit: number; total_pages: number } }> {
        const conditions: string[] = [`a.staff_id = $1`];
        const values: any[] = [staffId];
        let idx = 2;

        if (filters.startDate) { conditions.push(`a.date >= $${idx++}::date`); values.push(filters.startDate); }
        if (filters.endDate) { conditions.push(`a.date <= $${idx++}::date`); values.push(filters.endDate); }
        if (filters.status) { conditions.push(`a.status = $${idx++}`); values.push(filters.status); }

        const page = Math.max(1, Number(filters.page ?? 1));
        const limit = filters.limit ? Math.max(1, Number(filters.limit)) : undefined;
        const offset = limit ? (page - 1) * limit : 0;
        const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
        if (limit) values.push(limit, offset);

        const { rows } = await safeQuery(() => pool.query(
            `SELECT a.*,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(st.designation, '') AS staff_role,
                    COUNT(*) OVER() AS total_count
             FROM attendance a
             JOIN staff st ON st.id = a.staff_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY a.date DESC
             ${limitClause}`,
            values
        ));
        const total = rows.length ? Number(rows[0].total_count) : 0;
        const items = await withActivity(rows.map(({ total_count, ...r }) => r));
        const effectiveLimit = limit ?? Math.max(total, 1);
        return { items, pagination: { total, page, limit: effectiveLimit, total_pages: Math.max(1, Math.ceil(total / effectiveLimit)) } };
    },

    async findById(id: string): Promise<Attendance | null> {
        const { rows } = await pool.query(
            `SELECT a.*,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(st.designation, '') AS staff_role,
                    EXISTS (SELECT 1 FROM attendance_time_edits te WHERE te.attendance_id = a.id) AS edited
             FROM attendance a
             JOIN staff st ON st.id = a.staff_id
             WHERE a.id = $1`,
            [id]
        );
        return rows[0] ? (await withActivity(rows))[0] : null;
    },

    // ── Today view ───────────────────────────────────────────────────────────

    async findBySalonAndDate(salonId: string, date: string): Promise<Attendance[]> {
        const { rows } = await safeQuery(() => pool.query(
            `SELECT a.*,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(st.designation, '') AS staff_role,
                    EXISTS (SELECT 1 FROM attendance_time_edits te WHERE te.attendance_id = a.id) AS edited
             FROM attendance a
             JOIN staff st ON st.id = a.staff_id
             WHERE a.salon_id = $1 AND a.date = $2::date
             ORDER BY st.first_name ASC`,
            [salonId, date]
        ));
        return withActivity(rows);
    },

    // ── Monthly view ─────────────────────────────────────────────────────────

    async findBySalonAndMonth(salonId: string, year: number, month: number): Promise<Attendance[]> {
        const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
        const { rows } = await pool.query(
            `SELECT a.*,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(st.designation, '') AS staff_role,
                    EXISTS (SELECT 1 FROM attendance_time_edits te WHERE te.attendance_id = a.id) AS edited
             FROM attendance a
             JOIN staff st ON st.id = a.staff_id
             WHERE a.salon_id = $1
               AND date_trunc('month', a.date) = $2::date
             ORDER BY st.first_name ASC, a.date ASC`,
            [salonId, startDate]
        );
        return withActivity(rows);
    },

    // ── Date-range view ──────────────────────────────────────────────────────

    async findBySalonAndRange(salonId: string, startDate: string, endDate: string): Promise<Attendance[]> {
        const { rows } = await pool.query(
            `SELECT a.*,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(st.designation, '') AS staff_role,
                    EXISTS (SELECT 1 FROM attendance_time_edits te WHERE te.attendance_id = a.id) AS edited
             FROM attendance a
             JOIN staff st ON st.id = a.staff_id
             WHERE a.salon_id = $1
               AND a.date BETWEEN $2::date AND $3::date
             ORDER BY st.first_name ASC, a.date ASC`,
            [salonId, startDate, endDate]
        );
        return withActivity(rows);
    },

    // ── Upsert check-in ──────────────────────────────────────────────────────

    async upsertCheckIn(params: {
        salonId: string;
        staffId: string;
        date: string;
        checkIn: string;
        status: AttendanceStatus;
        source: AttendanceSource;
        note?: string;
        location?: string;
    }): Promise<Attendance> {
        const { salonId, staffId, date, checkIn, status, source, note, location } = params;
        const { rows } = await pool.query(
            `INSERT INTO attendance (salon_id, staff_id, date, check_in, status, source, note, check_in_location)
             VALUES ($1, $2, $3::date, $4::timestamptz, $5, $6, $7, $8)
             ON CONFLICT (salon_id, staff_id, date) DO UPDATE
             SET check_in  = EXCLUDED.check_in,
                 status    = EXCLUDED.status,
                 source    = EXCLUDED.source,
                 note      = COALESCE(EXCLUDED.note, attendance.note),
                 check_in_location = COALESCE(EXCLUDED.check_in_location, attendance.check_in_location),
                 updated_at = NOW()
             RETURNING *`,
            [salonId, staffId, date, checkIn, status, source, note ?? null, location ?? null]
        );
        return rows[0];
    },

    // ── Upsert check-out and recalculate hours ────────────────────────────────

    async upsertCheckOut(params: {
        salonId: string;
        staffId: string;
        date: string;
        checkOut: string;
        status: AttendanceStatus;
        hoursWorked: number;
        note?: string;
        location?: string;
    }): Promise<Attendance> {
        const { salonId, staffId, date, checkOut, status, hoursWorked, note, location } = params;
        const { rows } = await pool.query(
            `UPDATE attendance
             SET check_out    = $4::timestamptz,
                 hours_worked = $5,
                 status       = $6,
                 note         = COALESCE($7, note),
                 check_out_location = COALESCE($8, check_out_location),
                 updated_at   = NOW()
             WHERE salon_id = $1 AND staff_id = $2 AND date = $3::date
             RETURNING *`,
            [salonId, staffId, date, checkOut, hoursWorked, status, note ?? null, location ?? null]
        );
        return rows[0];
    },

    // Closes an earlier day that was left with an UNFINISHED BREAK, all in one transaction: the break is first ended at the time the admin
    // gives (or removed, when the admin says no break was actually taken), then the day's check-out is saved. Either both happen or
    // neither does. The attendance row is locked for the duration, so a repeated or concurrent request cannot double-apply: the
    // second one finds the day already checked out. Only this attendance record (by id) and its own break are touched.
    async closeDayWithBreakFix(p: {
        salonId: string; attendanceId: string; breakId: string; breakAction: "end" | "discard"; breakEnd?: string;
        checkOut: string; status: AttendanceStatus; hoursWorked: number; note?: string;
    }): Promise<Attendance | null> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const { rows: locked } = await client.query(
                `SELECT id, check_out FROM attendance WHERE id = $1 AND salon_id = $2 FOR UPDATE`, [p.attendanceId, p.salonId]);
            if (!locked[0]) { await client.query("ROLLBACK"); return null; }
            if (locked[0].check_out) { await client.query("ROLLBACK"); throw Object.assign(new Error("already checked out"), { appCode: "ALREADY_CHECKED_OUT" }); }
            if (p.breakAction === "end") {
                const r = await client.query(
                    `UPDATE attendance_breaks SET actual_end = $3::timestamptz, updated_at = NOW()
                     WHERE id = $1 AND attendance_id = $2 AND actual_end IS NULL AND actual_start < $3::timestamptz RETURNING id`,
                    [p.breakId, p.attendanceId, p.breakEnd]);
                if (!r.rows[0]) { await client.query("ROLLBACK"); throw Object.assign(new Error("break no longer open"), { appCode: "BREAK_CHANGED" }); }
            } else {
                const r = await client.query(
                    `DELETE FROM attendance_breaks WHERE id = $1 AND attendance_id = $2 AND actual_end IS NULL RETURNING id`,
                    [p.breakId, p.attendanceId]);
                if (!r.rows[0]) { await client.query("ROLLBACK"); throw Object.assign(new Error("break no longer open"), { appCode: "BREAK_CHANGED" }); }
            }
            const { rows } = await client.query(
                `UPDATE attendance SET check_out = $2::timestamptz, hours_worked = $3, status = $4, note = COALESCE($5, note), updated_at = NOW()
                 WHERE id = $1 RETURNING *`,
                [p.attendanceId, p.checkOut, p.hoursWorked, p.status, p.note ?? null]);
            await client.query("COMMIT");
            return rows[0];
        } catch (err) {
            try { await client.query("ROLLBACK"); } catch { /* already rolled back */ }
            throw err;
        } finally {
            client.release();
        }
    },

    // ── Upsert (used by auto-attendance and device push) ─────────────────────

    async upsert(params: {
        salonId: string;
        staffId: string;
        date: string;
        status: AttendanceStatus;
        source: AttendanceSource;
        checkIn?: string;
        checkOut?: string;
        hoursWorked?: number;
        note?: string;
    }): Promise<Attendance> {
        const { salonId, staffId, date, status, source, checkIn, checkOut, hoursWorked, note } = params;
        const { rows } = await pool.query(
            `INSERT INTO attendance (salon_id, staff_id, date, status, source, check_in, check_out, hours_worked, note)
             VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (salon_id, staff_id, date) DO UPDATE
             SET status       = EXCLUDED.status,
                 source       = CASE WHEN attendance.source = 'manual' THEN EXCLUDED.source ELSE attendance.source END,
                 check_in     = COALESCE(attendance.check_in, EXCLUDED.check_in),
                 check_out    = COALESCE(EXCLUDED.check_out, attendance.check_out),
                 hours_worked = COALESCE(EXCLUDED.hours_worked, attendance.hours_worked),
                 note         = COALESCE(EXCLUDED.note, attendance.note),
                 updated_at   = NOW()
             RETURNING *`,
            [salonId, staffId, date, status, source, checkIn ?? null, checkOut ?? null, hoursWorked ?? null, note ?? null]
        );
        return rows[0];
    },

    // ── Manual mark / edit ────────────────────────────────────────────────────

    async manualUpsert(params: {
        salonId: string;
        staffId: string;
        date: string;
        status: AttendanceStatus;
        checkIn?: string;
        checkOut?: string;
        hoursWorked?: number;
        note?: string;
    }): Promise<Attendance> {
        const { salonId, staffId, date, status, checkIn, checkOut, hoursWorked, note } = params;
        const { rows } = await pool.query(
            `INSERT INTO attendance (salon_id, staff_id, date, status, source, check_in, check_out, hours_worked, note)
             VALUES ($1, $2, $3::date, $4, 'manual', $5, $6, $7, $8)
             ON CONFLICT (salon_id, staff_id, date) DO UPDATE
             SET status       = EXCLUDED.status,
                 source       = 'manual',
                 check_in     = EXCLUDED.check_in,
                 check_out    = EXCLUDED.check_out,
                 hours_worked = EXCLUDED.hours_worked,
                 note         = EXCLUDED.note,
                 updated_at   = NOW()
             RETURNING *`,
            [salonId, staffId, date, status, checkIn ?? null, checkOut ?? null, hoursWorked ?? null, note ?? null]
        );
        return rows[0];
    },

    async updateById(existing: Attendance, patch: UpdateAttendanceBody, editor: string, team: boolean, audit?: { reason?: string | null; via?: string }): Promise<Attendance> {
        const keys = Object.keys(patch) as (keyof UpdateAttendanceBody)[];
        if (!keys.length) return existing;
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const { rows: [before] } = await client.query("SELECT * FROM attendance WHERE id=$1 AND salon_id=$2 FOR UPDATE", [existing.id, existing.salon_id]);
            const stamp = (value: string | null) => value ? new Date(value).getTime() : null;
            if (!before || stamp(before.check_in) !== stamp(existing.check_in) || stamp(before.check_out) !== stamp(existing.check_out)) {
                throw new AppError(409, "Attendance changed. Refresh and try again.", "ATTENDANCE_CHANGED");
            }
            const assignments = keys.map((key, index) => key + " = $" + (index + 2));
            const values: unknown[] = [existing.id, ...keys.map(key => patch[key])];
            const moved = patch.check_in !== undefined || patch.check_out !== undefined;
            if (moved) {
                if (team) await client.query("SET LOCAL salonox.attendance_correction = 'on'");
                const start = patch.check_in ?? before.check_in, end = patch.check_out ?? before.check_out;
                if (start && end) {
                    values.push(((Date.parse(end) - Date.parse(start)) / 3600000).toFixed(2));
                    assignments.push("hours_worked = $" + values.length);
                }
            }
            const { rows: [saved] } = await client.query(
                "UPDATE attendance SET " + assignments.join(", ") + ", updated_at=now() WHERE id=$1 RETURNING *",
                values);
            if (moved) await client.query(
                "INSERT INTO attendance_time_edits (salon_id, attendance_id, editor_id, old_in, new_in, old_out, new_out, reason, via) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
                [existing.salon_id, existing.id, editor, before.check_in, saved.check_in, before.check_out, saved.check_out, audit?.reason ?? null, audit?.via ?? "owner"]);
            await client.query("COMMIT");
            return saved;
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally { client.release(); }
    },

    // ── Daily summary counts ──────────────────────────────────────────────────

    async getDailySummaryCounts(salonId: string, date: string): Promise<{
        present: number; absent: number; late: number; on_leave: number; half_day: number;
    }> {
        const { rows } = await safeQuery(() => pool.query(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'present')  AS present,
               COUNT(*) FILTER (WHERE status = 'absent')   AS absent,
               COUNT(*) FILTER (WHERE status = 'late')     AS late,
               COUNT(*) FILTER (WHERE status = 'on_leave') AS on_leave,
               COUNT(*) FILTER (WHERE status = 'half_day') AS half_day
             FROM attendance
             WHERE salon_id = $1 AND date = $2::date`,
            [salonId, date]
        ));
        return {
            present:  parseInt(rows[0]?.present  ?? "0", 10),
            absent:   parseInt(rows[0]?.absent   ?? "0", 10),
            late:     parseInt(rows[0]?.late      ?? "0", 10),
            on_leave: parseInt(rows[0]?.on_leave  ?? "0", 10),
            half_day: parseInt(rows[0]?.half_day  ?? "0", 10),
        };
    },

    // ── Staff list for a salon (for today view) ───────────────────────────────

    async getActiveSalonStaff(salonId: string): Promise<{ id: string; full_name: string; role: string }[]> {
        const { rows } = await safeQuery(() => pool.query(
            `SELECT id,
                    TRIM(CONCAT(first_name, ' ', COALESCE(last_name, ''))) AS full_name,
                    COALESCE(designation, '')                               AS role
             FROM staff
             WHERE salon_id = $1 AND is_active = true
             ORDER BY first_name ASC`,
            [salonId]
        ));
        return rows;
    },

    // ── Export ────────────────────────────────────────────────────────────────

    async getMonthlyForExport(salonId: string, year: number, month: number): Promise<Attendance[]> {
        const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
        const { rows } = await pool.query(
            `SELECT a.*,
                    COALESCE((SELECT SUM(EXTRACT(EPOCH FROM (COALESCE(b.actual_end, a.check_out, NOW()) - b.actual_start))) FROM attendance_breaks b WHERE b.attendance_id = a.id), 0) AS break_seconds,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(st.designation, '') AS staff_role
             FROM attendance a
             JOIN staff st ON st.id = a.staff_id
             WHERE a.salon_id = $1
               AND date_trunc('month', a.date) = $2::date
             ORDER BY st.first_name ASC, a.date ASC`,
            [salonId, startDate]
        );
        return rows.map((r: any) => ({ ...r, date: toDateOnly(r.date) }));
    },

    // ── Scheduled hours from shift (for today view) ───────────────────────────

    async getScheduledHoursForStaff(
        salonId: string,
        date: string,
        dayOfWeek: number
    ): Promise<Map<string, { scheduled_hours: number | null; shift_start: string | null; is_off: boolean }>> {
        const { rows } = await safeQuery(() => pool.query(
            `WITH best_schedule AS (
               SELECT DISTINCT ON (ss.staff_id)
                 ss.staff_id,
                 ss.start_time,
                 ss.end_time,
                 ss.is_available
               FROM staff_schedules ss
               JOIN staff st ON st.id = ss.staff_id
               WHERE st.salon_id = $1
                 AND st.is_active = true
                 AND (ss.date = $2::date OR (ss.date IS NULL AND ss.day_of_week = $3))
               -- A date-specific row beats the weekly one; if a date has several rows (the schedule was edited more than once), the latest edit wins.
               ORDER BY ss.staff_id, ss.date NULLS LAST, ss.updated_at DESC NULLS LAST
             )
             SELECT
               staff_id,
               CASE WHEN is_available AND start_time IS NOT NULL AND end_time IS NOT NULL
                 THEN ROUND(
                   EXTRACT(EPOCH FROM (end_time::time - start_time::time)) / 3600.0,
                   2
                 )
                 ELSE NULL
               END AS scheduled_hours,
               -- Shift start for the day ("HH:MM") — lets the Check-In modal apply
               -- the half-day rule without a separate staff-list request.
               CASE WHEN is_available AND start_time IS NOT NULL
                 THEN to_char(start_time::time, 'HH24:MI')
                 ELSE NULL
               END AS shift_start,
               -- The schedule for this date says the staff member is NOT working (weekly off or a one-day off).
               (is_available = false) AS is_off
             FROM best_schedule`,
            [salonId, date, dayOfWeek]
        ));
        const map = new Map<string, { scheduled_hours: number | null; shift_start: string | null; is_off: boolean }>();
        for (const row of rows) {
            map.set(row.staff_id, {
                scheduled_hours: row.scheduled_hours != null ? parseFloat(row.scheduled_hours) : null,
                shift_start: row.shift_start ?? null,
                is_off: row.is_off === true,
            });
        }
        return map;
    },

    // ── Leave check ───────────────────────────────────────────────────────────

    async hasApprovedLeave(staffId: string, date: string): Promise<boolean> {
        const { rows } = await pool.query(
            `SELECT 1 FROM staff_leaves
             WHERE staff_id = $1
               AND status = 'approved'
               AND start_date::date <= $2::date
               AND end_date::date   >= $2::date
             LIMIT 1`,
            [staffId, date]
        );
        return rows.length > 0;
    },

    // Every (staff_id, date) pair covered by an approved leave that overlaps
    // the range — expanded via generate_series so a single multi-day leave
    // row still marks each individual day, matching how attendance rows are
    // one-per-day. Used by getRange to exclude leave days from hour totals
    // without a per-row query per staff member.
    async findApprovedLeaveDatesInRange(
        salonId: string,
        startDate: string,
        endDate: string
    ): Promise<{ staff_id: string; date: string }[]> {
        const { rows } = await pool.query(
            `SELECT sl.staff_id,
                    TO_CHAR(d.day, 'YYYY-MM-DD') AS date
             FROM staff_leaves sl
             JOIN staff st ON st.id = sl.staff_id AND st.salon_id = $1
             CROSS JOIN LATERAL generate_series(
               GREATEST(sl.start_date::date, $2::date),
               LEAST(sl.end_date::date, $3::date),
               interval '1 day'
             ) AS d(day)
             WHERE sl.status = 'approved'
               AND sl.start_date::date <= $3::date
               AND sl.end_date::date   >= $2::date`,
            [salonId, startDate, endDate]
        );
        return rows;
    },
};
