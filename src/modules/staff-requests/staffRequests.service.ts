import pool from "../../config/database";
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import { getSalonTimezone } from "../../config/salonTimezone";
import { salonDate } from "../attendance/staffAttendance.rules";
import { attendanceService } from "../attendance/attendance.service";
import { notificationsService } from "../notifications/notifications.service";
import { balanceFor, requestDays, splitPaid, withinCorrectionWindow, dayShift, DAY_PARTS, type DayPart } from "./leave.logic";

// Leave requests, attendance corrections and the owner's single inbox (QA plan Phase 2).

export type Caller = { userId: string; role: string; salonId: string };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const OPEN_APPOINTMENT = `LOWER(a.status::text) NOT IN ('cancelled', 'no-show', 'paid', 'deleted', 'completed')`;

const DEFAULT_TYPES: Array<[string, number | null, boolean, number]> = [["Casual", 12, true, 1], ["Sick", 6, true, 2], ["Unpaid", null, false, 3]];

// Push and in-app notices must never fail the request that caused them.
async function notify(salonId: string, staffUserId: string | null, title: string, body: string, ref?: string) {
    try {
        await notificationsService.create({ salon_id: salonId, type: "staff_request", event_key: "otherUpdates", title, body, reference_id: ref, ...(staffUserId ? { target_staff_user_id: staffUserId } : {}) }, { persistWhenPushDisabled: true });
    } catch (error) {
        logger.warn("staffRequests notify failed", { error });
    }
}

async function staffRow(salonId: string, staffId: string) {
    const { rows } = await pool.query(
        `SELECT id, user_id, branch_id, TRIM(CONCAT(first_name, ' ', COALESCE(last_name, ''))) AS name FROM staff WHERE id = $1 AND salon_id = $2`, [staffId, salonId]);
    if (!rows[0]) throw new AppError(404, "Staff not found", "NOT_FOUND");
    return rows[0] as { id: string; user_id: string | null; branch_id: string | null; name: string };
}

export async function ensureLeaveTypes(salonId: string) {
    const { rows } = await pool.query(`SELECT 1 FROM leave_types WHERE salon_id = $1 LIMIT 1`, [salonId]);
    if (rows.length) return;
    for (const [name, quota, paid, ord] of DEFAULT_TYPES) {
        await pool.query(`INSERT INTO leave_types (salon_id, name, days_per_year, is_paid, sort_order) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [salonId, name, quota, paid, ord]);
    }
}

async function loadType(salonId: string, leaveTypeId: unknown) {
    // Only an id from the list is accepted (QA P2-12): free text like "sick leave" is refused.
    if (typeof leaveTypeId !== "string" || !/^[0-9a-f-]{36}$/i.test(leaveTypeId)) throw new AppError(400, "leave_type_id is required", "VALIDATION_ERROR");
    const { rows } = await pool.query(`SELECT * FROM leave_types WHERE id = $1 AND salon_id = $2 AND is_active = true`, [leaveTypeId, salonId]);
    if (!rows[0]) throw new AppError(400, "Unknown leave type", "VALIDATION_ERROR");
    return rows[0] as { id: string; name: string; days_per_year: string | null; is_paid: boolean };
}

async function usage(staffId: string, typeId: string, year: number) {
    const { rows } = await pool.query(
        `SELECT COALESCE(SUM(days - unpaid_days) FILTER (WHERE status = 'approved'), 0)::float AS used,
                COALESCE(SUM(days - unpaid_days) FILTER (WHERE status = 'pending'), 0)::float AS pending
         FROM staff_leaves WHERE staff_id = $1 AND leave_type_id = $2 AND EXTRACT(YEAR FROM start_date::date) = $3`, [staffId, typeId, year]);
    return { used: Number(rows[0]?.used ?? 0), pending: Number(rows[0]?.pending ?? 0) };
}

/** Appointments of this staff member on the leave's dates that are still open. */
async function clashingAppointments(salonId: string, staffId: string, start: string, end: string, tz: string) {
    const { rows } = await pool.query(
        `SELECT a.id, a.scheduled_at, a.status, COALESCE(c.full_name, 'Walk-in Client') AS client_name
         FROM appointments a LEFT JOIN clients c ON c.id = a.client_id
         WHERE a.salon_id = $1 AND a.deleted_at IS NULL AND ${OPEN_APPOINTMENT}
           AND (a.scheduled_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date
           AND (a.staff_id::text = $5 OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(COALESCE(a.services::jsonb, '[]'::jsonb)) s
                WHERE s->>'staff_id' = $5 OR COALESCE(s->'co_staff_ids', '[]'::jsonb) ? $5))
         ORDER BY a.scheduled_at`, [salonId, start, end, tz, staffId]);
    return rows as Array<{ id: string; scheduled_at: string; status: string; client_name: string }>;
}

// Which staff the caller may decide for: owners and admins see everyone; a manager sees their own branch except themselves.
async function scope(caller: Caller): Promise<{ all: boolean; branchId: string | null; ownStaffId: string | null }> {
    if (caller.role === "salon_owner" || caller.role === "admin") return { all: true, branchId: null, ownStaffId: null };
    const { rows } = await pool.query(`SELECT id, branch_id FROM staff WHERE user_id = $1 AND salon_id = $2 AND is_active = true ORDER BY created_at DESC LIMIT 1`, [caller.userId, caller.salonId]);
    if (!rows[0]) throw new AppError(403, "Not allowed", "FORBIDDEN");
    return { all: false, branchId: rows[0].branch_id ?? null, ownStaffId: rows[0].id };
}

export async function assertMayDecide(caller: Caller, staffId: string) {
    const sc = await scope(caller);
    if (sc.all) return;
    if (staffId === sc.ownStaffId) throw new AppError(403, "Your own requests are decided by the owner", "FORBIDDEN");
    const { rows } = await pool.query(`SELECT branch_id FROM staff WHERE id = $1 AND salon_id = $2`, [staffId, caller.salonId]);
    if (!rows[0] || !sc.branchId || rows[0].branch_id !== sc.branchId) throw new AppError(403, "This request is outside your branch", "FORBIDDEN");
}

export const staffRequestsService = {
    // ── Leave types and balances ───────────────────────────────────────────
    async leaveTypes(salonId: string) {
        await ensureLeaveTypes(salonId);
        const { rows } = await pool.query(`SELECT id, name, days_per_year::float AS days_per_year, is_paid, sort_order FROM leave_types WHERE salon_id = $1 AND is_active = true ORDER BY sort_order, name`, [salonId]);
        return rows;
    },

    async balances(salonId: string, staffId: string, year?: number) {
        await staffRow(salonId, staffId);
        const types = await this.leaveTypes(salonId);
        const y = year ?? Number(salonDate(new Date(), await getSalonTimezone(salonId)).slice(0, 4));
        return Promise.all(types.map(async (t: any) => {
            const u = await usage(staffId, t.id, y);
            return { leave_type_id: t.id, name: t.name, is_paid: t.is_paid, ...balanceFor(t.name, t.days_per_year, u.used, u.pending) };
        }));
    },

    // ── Leave requests ─────────────────────────────────────────────────────
    async myLeaves(staffId: string) {
        const { rows } = await pool.query(
            `SELECT sl.id, sl.leave_type_id, COALESCE(lt.name, sl.leave_type) AS leave_type, sl.status, sl.reason, sl.rejection_reason,
                    to_char(sl.start_date::date, 'YYYY-MM-DD') AS start_date, to_char(sl.end_date::date, 'YYYY-MM-DD') AS end_date,
                    sl.day_part, sl.days::float AS days, sl.unpaid_days::float AS unpaid_days, sl.over_quota, sl.added_by_owner,
                    (sl.cancel_requested_at IS NOT NULL) AS cancel_requested, sl.created_at
             FROM staff_leaves sl LEFT JOIN leave_types lt ON lt.id = sl.leave_type_id
             WHERE sl.staff_id = $1 ORDER BY sl.start_date DESC`, [staffId]);
        return rows;
    },

    /** Staff request (byOwner false) or a leave the owner adds directly (byOwner true: saved as Approved). */
    async createLeave(salonId: string, staffId: string, body: any, opts: { byOwner: boolean; userId: string }) {
        const staff = await staffRow(salonId, staffId);
        const type = await loadType(salonId, body?.leave_type_id);
        const start = String(body?.start_date ?? "");
        const end = String(body?.end_date ?? start);
        const dayPart = (body?.day_part ?? "full") as DayPart;
        if (!DATE.test(start) || !DATE.test(end)) throw new AppError(400, "start_date and end_date must be YYYY-MM-DD", "VALIDATION_ERROR");
        if (!DAY_PARTS.includes(dayPart)) throw new AppError(400, "day_part must be full, first_half or second_half", "VALIDATION_ERROR");
        const days = requestDays(start, end, dayPart);
        if (days <= 0) throw new AppError(400, "The end date is before the start date", "VALIDATION_ERROR");
        if (dayPart !== "full" && start !== end) throw new AppError(400, "A half day is for a single date", "VALIDATION_ERROR");
        const { rows: overlap } = await pool.query(
            `SELECT 1 FROM staff_leaves WHERE staff_id = $1 AND status IN ('pending','approved') AND start_date::date <= $3::date AND end_date::date >= $2::date
               AND NOT (day_part <> 'full' AND $4 <> 'full' AND day_part <> $4) LIMIT 1`, [staffId, start, end, dayPart]);
        if (overlap.length) throw new AppError(409, "There is already a leave request on these dates", "LEAVE_OVERLAP");

        const quota = type.days_per_year === null ? null : Number(type.days_per_year);
        const u = await usage(staffId, type.id, Number(start.slice(0, 4)));
        const { unpaidDays, overQuota } = splitPaid(type.is_paid, quota, u.used, u.pending, days);
        const status = opts.byOwner ? "approved" : "pending";
        const { rows } = await pool.query(
            `INSERT INTO staff_leaves (staff_id, start_date, end_date, leave_type, leave_type_id, status, reason, day_part, days, unpaid_days, over_quota, added_by_owner, decided_by, decided_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
            [staffId, start, end, type.name, type.id, status, body?.reason ? String(body.reason).slice(0, 500) : null, dayPart, days, unpaidDays, overQuota, opts.byOwner, opts.byOwner ? opts.userId : null, opts.byOwner ? new Date() : null]);
        const leave = rows[0];
        if (opts.byOwner) {
            await this.syncReassignments(salonId, leave);
            await notify(salonId, staff.user_id, "Leave added", `${type.name} leave was added for ${start}${end !== start ? ` to ${end}` : ""}.`, leave.id);
        } else {
            await notify(salonId, null, "New leave request", `${staff.name} asked for ${days} day${days === 1 ? "" : "s"} of ${type.name} leave (${start}).`, leave.id);
        }
        return { ...leave, will_be_unpaid: unpaidDays > 0 };
    },

    /** Staff cancels their own request. A pending one is cancelled at once; an approved one waits for approval (QA P2-09, P2-10). */
    async cancelMyLeave(salonId: string, staffId: string, leaveId: string) {
        const staff = await staffRow(salonId, staffId);
        const { rows } = await pool.query(`SELECT * FROM staff_leaves WHERE id = $1 AND staff_id = $2`, [leaveId, staffId]);
        const leave = rows[0];
        if (!leave) throw new AppError(404, "Leave not found", "NOT_FOUND");
        if (leave.status === "pending") {
            const { rows: out } = await pool.query(`UPDATE staff_leaves SET status = 'cancelled' WHERE id = $1 RETURNING *`, [leaveId]);
            return out[0];
        }
        if (leave.status === "approved") {
            if (leave.cancel_requested_at) return leave;
            const { rows: out } = await pool.query(`UPDATE staff_leaves SET cancel_requested_at = NOW() WHERE id = $1 RETURNING *`, [leaveId]);
            await notify(salonId, null, "Leave cancel request", `${staff.name} asked to cancel approved leave on ${String(leave.start_date).slice(0, 10)}.`, leaveId);
            return out[0];
        }
        throw new AppError(409, "This leave can no longer be cancelled", "INVALID_STATE");
    },

    /** Approve or reject a leave request, or settle a cancel request. */
    async decideLeave(caller: Caller, leaveId: string, decision: "approve" | "reject", note?: string) {
        const { rows } = await pool.query(
            `SELECT sl.*, st.salon_id, st.user_id AS staff_user_id FROM staff_leaves sl JOIN staff st ON st.id = sl.staff_id WHERE sl.id = $1 AND st.salon_id = $2`, [leaveId, caller.salonId]);
        const leave = rows[0];
        if (!leave) throw new AppError(404, "Leave not found", "NOT_FOUND");
        await assertMayDecide(caller, leave.staff_id);
        const text = (note ?? "").trim();

        if (leave.status === "approved" && leave.cancel_requested_at) {          // a cancel request
            if (decision === "approve") {
                await pool.query(`UPDATE staff_leaves SET status = 'cancelled', cancel_requested_at = NULL, decided_by = $2, decided_at = NOW() WHERE id = $1`, [leaveId, caller.userId]);
                await pool.query(`UPDATE leave_reassignments SET status = 'done', resolved_at = NOW() WHERE leave_id = $1 AND status = 'open'`, [leaveId]);
                await notify(caller.salonId, leave.staff_user_id, "Leave cancelled", "Your leave was cancelled.", leaveId);
            } else {
                await pool.query(`UPDATE staff_leaves SET cancel_requested_at = NULL WHERE id = $1`, [leaveId]);
                await notify(caller.salonId, leave.staff_user_id, "Leave cancel request declined", text ? `Your leave stays approved. ${text}` : "Your leave stays approved.", leaveId);
            }
            return this.getLeave(caller.salonId, leaveId);
        }
        if (leave.status !== "pending") throw new AppError(409, "This request has already been decided", "INVALID_STATE");

        if (decision === "reject") {
            if (!text) throw new AppError(400, "A reason is required when rejecting a leave request.", "VALIDATION_ERROR");
            await pool.query(`UPDATE staff_leaves SET status = 'rejected', rejection_reason = $2, decided_by = $3, decided_at = NOW() WHERE id = $1`, [leaveId, text, caller.userId]);
            await notify(caller.salonId, leave.staff_user_id, "Leave rejected", text, leaveId);
        } else {
            await pool.query(`UPDATE staff_leaves SET status = 'approved', rejection_reason = NULL, decided_by = $2, decided_at = NOW() WHERE id = $1`, [leaveId, caller.userId]);
            await this.syncReassignments(caller.salonId, { ...leave, status: "approved" });
            await notify(caller.salonId, leave.staff_user_id, "Leave approved", `Your leave on ${String(leave.start_date).slice(0, 10)} was approved.`, leaveId);
        }
        return this.getLeave(caller.salonId, leaveId);
    },

    async getLeave(salonId: string, leaveId: string) {
        const { rows } = await pool.query(`SELECT sl.* FROM staff_leaves sl JOIN staff st ON st.id = sl.staff_id WHERE sl.id = $1 AND st.salon_id = $2`, [leaveId, salonId]);
        return rows[0];
    },

    /** Put the open bookings that clash with an approved leave on the "Needs reassigning" list (QA P2-07). */
    async syncReassignments(salonId: string, leave: { id: string; staff_id: string; start_date: any; end_date: any }) {
        const tz = await getSalonTimezone(salonId);
        const clashes = await clashingAppointments(salonId, leave.staff_id, String(leave.start_date).slice(0, 10), String(leave.end_date).slice(0, 10), tz);
        for (const c of clashes) {
            await pool.query(`INSERT INTO leave_reassignments (salon_id, leave_id, appointment_id, staff_id) VALUES ($1,$2,$3,$4) ON CONFLICT (leave_id, appointment_id) DO NOTHING`, [salonId, leave.id, c.id, leave.staff_id]);
        }
        return clashes.length;
    },

    async needsReassigning(salonId: string) {
        const { rows } = await pool.query(
            `SELECT r.id, r.leave_id, r.appointment_id, a.scheduled_at, COALESCE(c.full_name, 'Walk-in Client') AS client_name,
                    TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name
             FROM leave_reassignments r JOIN appointments a ON a.id = r.appointment_id
             LEFT JOIN clients c ON c.id = a.client_id JOIN staff st ON st.id = r.staff_id
             WHERE r.salon_id = $1 AND r.status = 'open' AND a.deleted_at IS NULL AND ${OPEN_APPOINTMENT}
               AND (a.staff_id::text = r.staff_id::text OR a.staff_id IS NULL OR a.services::text LIKE '%' || r.staff_id::text || '%')
             ORDER BY a.scheduled_at`, [salonId]);
        return rows;
    },

    async resolveReassignment(salonId: string, id: string) {
        const { rowCount } = await pool.query(`UPDATE leave_reassignments SET status = 'done', resolved_at = NOW() WHERE id = $1 AND salon_id = $2`, [id, salonId]);
        if (!rowCount) throw new AppError(404, "Not found", "NOT_FOUND");
    },

    // ── Corrections ("Fix this day") ───────────────────────────────────────
    async createCorrection(salonId: string, staffId: string, body: any) {
        const staff = await staffRow(salonId, staffId);
        const date = String(body?.date ?? "");
        const reason = String(body?.reason ?? "").trim();
        if (!DATE.test(date)) throw new AppError(400, "date must be YYYY-MM-DD", "VALIDATION_ERROR");
        if (!reason) throw new AppError(400, "A reason is required", "VALIDATION_ERROR");
        const reqIn = body?.check_in ? String(body.check_in) : null;
        const reqOut = body?.check_out ? String(body.check_out) : null;
        for (const v of [reqIn, reqOut]) if (v && !Number.isFinite(Date.parse(v))) throw new AppError(400, "Invalid time", "VALIDATION_ERROR");
        if (!reqIn && !reqOut) throw new AppError(400, "Give the corrected check-in or check-out", "VALIDATION_ERROR");

        const tz = await getSalonTimezone(salonId);
        const today = salonDate(new Date(), tz);
        const settings = await attendanceService.getSettings(salonId);
        const windowDays = Number((settings as any).correction_window_days ?? 7);
        if (date > today) throw new AppError(400, "You cannot correct a future day", "VALIDATION_ERROR");
        if (!withinCorrectionWindow(date, today, windowDays)) throw new AppError(400, `Corrections allowed for ${windowDays} days`, "CORRECTION_WINDOW");
        const { rows: paid } = await pool.query(
            `SELECT 1 FROM payroll_entries WHERE salon_id = $1 AND staff_id = $2 AND period_start::date <= $3::date AND period_end::date >= $3::date
               AND (status = 'paid' OR locked_at IS NOT NULL) LIMIT 1`, [salonId, staffId, date]);
        if (paid.length) throw new AppError(409, "This day is in a paid payroll period and can no longer be corrected", "PERIOD_PAID");
        const { rows: dup } = await pool.query(`SELECT 1 FROM attendance_corrections WHERE staff_id = $1 AND date = $2::date AND status = 'pending'`, [staffId, date]);
        if (dup.length) throw new AppError(409, "A correction for this day is already waiting", "DUPLICATE");

        const { rows: att } = await pool.query(`SELECT check_in, check_out FROM attendance WHERE salon_id = $1 AND staff_id = $2 AND date = $3::date`, [salonId, staffId, date]);
        const { rows } = await pool.query(
            `INSERT INTO attendance_corrections (salon_id, staff_id, date, original_check_in, original_check_out, requested_check_in, requested_check_out, reason)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
            [salonId, staffId, date, att[0]?.check_in ?? null, att[0]?.check_out ?? null, reqIn ?? att[0]?.check_in ?? null, reqOut ?? att[0]?.check_out ?? null, reason.slice(0, 500)]);
        await notify(salonId, null, "Attendance correction", `${staff.name} asked to correct ${date}.`, rows[0].id);
        return rows[0];
    },

    async myCorrections(staffId: string) {
        const { rows } = await pool.query(`SELECT * FROM attendance_corrections WHERE staff_id = $1 ORDER BY created_at DESC LIMIT 100`, [staffId]);
        return rows;
    },

    async cancelMyCorrection(salonId: string, staffId: string, id: string) {
        const { rows } = await pool.query(`UPDATE attendance_corrections SET status = 'cancelled' WHERE id = $1 AND staff_id = $2 AND salon_id = $3 AND status = 'pending' RETURNING *`, [id, staffId, salonId]);
        if (!rows[0]) throw new AppError(404, "No pending correction found", "NOT_FOUND");
        return rows[0];
    },

    async decideCorrection(caller: Caller, id: string, decision: "approve" | "reject", note?: string) {
        const { rows } = await pool.query(`SELECT c.*, st.user_id AS staff_user_id FROM attendance_corrections c JOIN staff st ON st.id = c.staff_id WHERE c.id = $1 AND c.salon_id = $2`, [id, caller.salonId]);
        const c = rows[0];
        if (!c) throw new AppError(404, "Correction not found", "NOT_FOUND");
        await assertMayDecide(caller, c.staff_id);
        if (c.status !== "pending") throw new AppError(409, "This request has already been decided", "INVALID_STATE");
        const text = (note ?? "").trim();
        if (decision === "reject") {
            if (!text) throw new AppError(400, "A reason is required when rejecting", "VALIDATION_ERROR");
            await pool.query(`UPDATE attendance_corrections SET status = 'rejected', reject_reason = $2, decided_by = $3, decided_at = NOW() WHERE id = $1`, [id, text, caller.userId]);
            await notify(caller.salonId, c.staff_user_id, "Correction rejected", text, id);
            return { id, status: "rejected" };
        }
        const date = String(c.date instanceof Date ? c.date.toISOString() : c.date).slice(0, 10);
        const { rows: att } = await pool.query(`SELECT id FROM attendance WHERE salon_id = $1 AND staff_id = $2 AND date = $3::date`, [caller.salonId, c.staff_id, date]);
        const patch = { check_in: c.requested_check_in ? new Date(c.requested_check_in).toISOString() : undefined, check_out: c.requested_check_out ? new Date(c.requested_check_out).toISOString() : undefined };
        if (att[0]) {
            await attendanceService.updateRecord(att[0].id, patch, caller.userId, true, { reason: c.reason, via: "correction" });
        } else if (patch.check_in) {
            await attendanceService.manualMark(caller.salonId, { staff_id: c.staff_id, date, status: "present", check_in: patch.check_in, check_out: patch.check_out, note: `Correction: ${c.reason}` } as any);
        } else {
            throw new AppError(400, "There is no check-in to correct", "VALIDATION_ERROR");
        }
        await pool.query(`UPDATE attendance_corrections SET status = 'approved', decided_by = $2, decided_at = NOW() WHERE id = $1`, [id, caller.userId]);
        await notify(caller.salonId, c.staff_user_id, "Correction approved", `Your attendance for ${date} was corrected.`, id);
        return { id, status: "approved" };
    },

    /** Approve several simple corrections in one go (QA P2-18). Each is decided on its own; failures are listed, never hidden. */
    async bulkApproveCorrections(caller: Caller, ids: string[]) {
        const done: string[] = []; const failed: Array<{ id: string; error: string }> = [];
        for (const id of ids.slice(0, 50)) {
            try { await this.decideCorrection(caller, id, "approve"); done.push(id); }
            catch (e: any) { failed.push({ id, error: e?.message ?? "Failed" }); }
        }
        return { approved: done, failed };
    },

    // ── The inbox ──────────────────────────────────────────────────────────
    async inbox(caller: Caller) {
        const sc = await scope(caller);
        const tz = await getSalonTimezone(caller.salonId);
        const params: unknown[] = [caller.salonId];
        let staffFilter = "";
        if (!sc.all) {
            params.push(sc.branchId, sc.ownStaffId);
            staffFilter = ` AND st.branch_id IS NOT DISTINCT FROM $2 AND st.id <> $3`;
        }
        const { rows: leaves } = await pool.query(
            `SELECT sl.id, sl.staff_id, TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    COALESCE(lt.name, sl.leave_type) AS leave_type, sl.status, sl.reason, sl.day_part, sl.days::float AS days, sl.unpaid_days::float AS unpaid_days, sl.over_quota,
                    to_char(sl.start_date::date, 'YYYY-MM-DD') AS start_date, to_char(sl.end_date::date, 'YYYY-MM-DD') AS end_date,
                    (sl.cancel_requested_at IS NOT NULL) AS cancel_requested, sl.created_at
             FROM staff_leaves sl JOIN staff st ON st.id = sl.staff_id LEFT JOIN leave_types lt ON lt.id = sl.leave_type_id
             WHERE st.salon_id = $1 AND (sl.status = 'pending' OR (sl.status = 'approved' AND sl.cancel_requested_at IS NOT NULL))${staffFilter}
             ORDER BY sl.created_at`, params);
        const { rows: corrections } = await pool.query(
            `SELECT c.id, c.staff_id, TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name, to_char(c.date, 'YYYY-MM-DD') AS date,
                    c.original_check_in, c.original_check_out, c.requested_check_in, c.requested_check_out, c.reason, c.created_at
             FROM attendance_corrections c JOIN staff st ON st.id = c.staff_id
             WHERE c.salon_id = $1 AND c.status = 'pending'${staffFilter} ORDER BY c.created_at`, params);

        // Punches flagged by the geofence (QA P3-13, P3-14): shown for review, never blocking.
        let flags: any[] = [];
        try {
            flags = (await pool.query(
                `SELECT a.id, a.staff_id, TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name, to_char(a.date, 'YYYY-MM-DD') AS date,
                        a.location_flag, a.location_distance_m, a.check_in AS created_at
                 FROM attendance a JOIN staff st ON st.id = a.staff_id
                 WHERE a.salon_id = $1 AND a.location_flag IS NOT NULL AND a.location_flag_reviewed_at IS NULL AND a.date >= CURRENT_DATE - 14${staffFilter}
                 ORDER BY a.check_in`, params)).rows;
        } catch (e: any) {
            if (e?.code !== "42703") throw e;           // Phase 3 SQL not run yet
        }

        const items: any[] = [];
        for (const f of flags) items.push({ kind: "location_flag", ...f });
        for (const l of leaves) {
            const clashes = await clashingAppointments(caller.salonId, l.staff_id, l.start_date, l.end_date, tz);
            items.push({ kind: l.cancel_requested ? "leave_cancel" : "leave", ...l, appointments_booked: clashes.length, appointments: clashes });
        }
        for (const c of corrections) {
            items.push({ kind: "correction", ...c, check_out_day_shift: dayShift(c.date, c.requested_check_out ? new Date(c.requested_check_out).toISOString() : null, tz) });
        }
        items.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
        return {
            counts: { total: items.length, leaves: leaves.length, corrections: corrections.length, location_flags: flags.length },
            items,
            needs_reassigning: await this.needsReassigning(caller.salonId),
        };
    },

    async dismissLocationFlag(caller: Caller, attendanceId: string) {
        const { rows } = await pool.query(`SELECT staff_id FROM attendance WHERE id = $1 AND salon_id = $2`, [attendanceId, caller.salonId]);
        if (!rows[0]) throw new AppError(404, "Not found", "NOT_FOUND");
        await assertMayDecide(caller, rows[0].staff_id);
        await pool.query(`UPDATE attendance SET location_flag_reviewed_at = NOW() WHERE id = $1`, [attendanceId]);
    },

    /** Pending items that block paying a period (QA P2-20). */
    async pendingForPayroll(salonId: string, start: string, end: string, staffId?: string) {
        const params: unknown[] = [salonId, start, end];
        const only = staffId ? (params.push(staffId), ` AND st.id = $${params.length}`) : "";
        const { rows: leaves } = await pool.query(
            `SELECT sl.id, sl.staff_id, 'leave' AS kind, TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name,
                    to_char(sl.start_date::date, 'YYYY-MM-DD') AS date
             FROM staff_leaves sl JOIN staff st ON st.id = sl.staff_id
             WHERE st.salon_id = $1 AND sl.status = 'pending' AND sl.start_date::date <= $3::date AND sl.end_date::date >= $2::date${only}`, params);
        const { rows: corrections } = await pool.query(
            `SELECT c.id, c.staff_id, 'correction' AS kind, TRIM(CONCAT(st.first_name, ' ', COALESCE(st.last_name, ''))) AS staff_name, to_char(c.date, 'YYYY-MM-DD') AS date
             FROM attendance_corrections c JOIN staff st ON st.id = c.staff_id
             WHERE c.salon_id = $1 AND c.status = 'pending' AND c.date BETWEEN $2::date AND $3::date${only}`, params);
        return [...leaves, ...corrections];
    },

    // ── 48 hour reminder (QA P2-19) ────────────────────────────────────────
    async sendReminders(): Promise<number> {
        const { rows } = await pool.query(
            `WITH l AS (UPDATE staff_leaves SET reminder_sent_at = NOW() WHERE status = 'pending' AND reminder_sent_at IS NULL AND created_at < NOW() - interval '48 hours' RETURNING staff_id),
                  c AS (UPDATE attendance_corrections SET reminder_sent_at = NOW() WHERE status = 'pending' AND reminder_sent_at IS NULL AND created_at < NOW() - interval '48 hours' RETURNING staff_id)
             SELECT st.salon_id, COUNT(*)::int AS n FROM (SELECT staff_id FROM l UNION ALL SELECT staff_id FROM c) x JOIN staff st ON st.id = x.staff_id GROUP BY st.salon_id`);
        for (const r of rows) await notify(r.salon_id, null, "Requests waiting", `${r.n} staff request${r.n === 1 ? " is" : "s are"} waiting for 2 days or more.`);
        return rows.reduce((s: number, r: any) => s + r.n, 0);
    },
};
