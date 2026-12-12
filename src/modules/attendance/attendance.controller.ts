import { staffHasPermission } from "../../middleware/permission.middleware";
import logger from "../../config/logger";
import { getSalonTimezone } from "../../config/salonTimezone";
import pool from "../../config/database";
import { attendanceRepository } from "./attendance.repository";
import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { attendanceService, emitAttendanceUpdated } from "./attendance.service";
import { attendanceUndoService } from "./attendance.undo";
import { isMobileStaffRequest } from "../notifications/staffNotificationScope";
import { staffAttendanceState, staffSelfCheckIn, staffSelfCheckOut } from "./staffAttendance.service";
import {
    CheckInBody, CheckOutBody, PushAttendanceBody,
    ManualMarkBody, UpdateAttendanceBody, UpdateSettingsBody,
} from "./attendance.types";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string | null } };

// The staff member must belong to the caller's salon. Only the mobile staff
// app is limited to its own staff record; web staff keep what their Roles &
// Permissions allow (enforced on the routes).
async function assertStaffScope(req: AuthRequest, staffId: string) {
  const salonId = req.user?.salonId;
  if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
  const { rows } = await pool.query("SELECT user_id FROM staff WHERE id = $1 AND salon_id = $2", [staffId, salonId]);
  if (!rows.length || (isMobileStaffRequest(req) && rows[0].user_id !== req.user?.userId)) throw new AppError(403, "Attendance access denied", "FORBIDDEN");
}
async function mayCorrectTeam(req: AuthRequest) {
  const user = req.user;
  if (!user?.salonId) return false;
  if (user.role === "salon_owner" || user.role === "admin") return true;
  if (!await staffHasPermission(user, "edit_attendance")) return false;
  const manager = await pool.query(
    "SELECT 1 FROM staff s JOIN roles r ON r.id = s.role_id WHERE s.user_id=$1 AND s.salon_id=$2 AND lower(r.name)='manager'",
    [user.userId, user.salonId]);
  return manager.rowCount === 1;
}

export const attendanceController = {
    async correctionRecords(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            if (!await mayCorrectTeam(req)) throw new AppError(403, "Attendance access denied", "FORBIDDEN");
            const date = String(req.query.date ?? "");
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AppError(400, "Select an attendance date", "INVALID_DATE");
            const rows = await attendanceRepository.findBySalonAndDate(req.user!.salonId!, date);
            return sendSuccess(res, 200, rows, "Attendance records");
        } catch (err) { return next(err); }
    },
    async editHistory(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            if (!await mayCorrectTeam(req)) throw new AppError(403, "Attendance access denied", "FORBIDDEN");
            const { rows } = await pool.query(
              `SELECT h.*, COALESCE(NULLIF(trim(concat(u.first_name, ' ', u.last_name)), ''), h.editor_id::text) AS editor
               FROM attendance_time_edits h LEFT JOIN users u ON u.id=h.editor_id
               WHERE h.salon_id=$1 AND h.attendance_id=$2 ORDER BY h.edited_at DESC, h.id DESC`,
              [req.user!.salonId, req.params.id]);
            return sendSuccess(res, 200, rows, "Attendance edit history");
        } catch (err) { return next(err); }
    },

    // ── Settings ──────────────────────────────────────────────────────────────

    async getSettings(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const settings = await attendanceService.getSettings(salonId);
            return sendSuccess(res, 200, settings, "Settings fetched");
        } catch (err) { return next(err); }
    },

    async updateSettings(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const settings = await attendanceService.updateSettings(salonId, req.body as UpdateSettingsBody);
            return sendSuccess(res, 200, settings, "Settings updated");
        } catch (err) { return next(err); }
    },

    async getStaffPresence(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const presence = await attendanceService.getStaffPresence(salonId);
            return sendSuccess(res, 200, presence, "Staff presence fetched");
        } catch (err) { return next(err); }
    },

    // ── Check In / Out ────────────────────────────────────────────────────────

    async checkIn(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            if (!isMobileStaffRequest(req)) await assertStaffScope(req, req.body.staff_id);
            if (isMobileStaffRequest(req)) {
                const record = (await staffSelfCheckIn(req.user!.userId, salonId)).record;
                return sendSuccess(res, 200, record, "Checked in successfully");
            }
            const record = await attendanceService.checkIn(salonId, req.body as CheckInBody, req.user?.userId);
            // Today's check-in is saved. Any earlier day still missing its check-out is reported alongside (oldest first) so the
            // screen can now ask for it; it never blocks today's check-in.
            // This lookup is secondary: today's check-in is already committed, so a failure here must not turn the request into a
            // 500 (the screen would claim the check-in failed). It is logged as an error, and the response says the check could not
            // run; the attendance list still flags the staff member's open earlier days on the next load.
            let previous_incomplete: Awaited<ReturnType<typeof attendanceService.openPreviousSessions>> = [];
            let previous_check_failed = false;
            try {
                previous_incomplete = await attendanceService.openPreviousSessions(salonId, record.staff_id, String(record.check_in));
            } catch (lookupErr) {
                previous_check_failed = true;
                logger.error("attendance.checkIn: check-in saved, but the earlier-incomplete-days lookup failed", {
                    salonId, staffId: record.staff_id, attendanceId: record.id, error: lookupErr instanceof Error ? lookupErr.message : String(lookupErr),
                });
            }
            return sendSuccess(res, 200, { ...record, previous_incomplete, previous_check_failed }, "Checked in successfully");
        } catch (err) {
            return next(err);
        }
    },

    async checkOut(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            if (!isMobileStaffRequest(req)) await assertStaffScope(req, req.body.staff_id);
            const record = isMobileStaffRequest(req)
                ? (await staffSelfCheckOut(req.user!.userId, salonId)).record
                : await attendanceService.checkOut(salonId, req.body as CheckOutBody, req.user?.userId);
            return sendSuccess(res, 200, record, "Checked out successfully");
        } catch (err) { return next(err); }
    },

    // Manager/owner starts or ends a break on a staff member's behalf (web Calendar). Staff on the
    // mobile app use their own /mobile-staff break flow, so this is web-only.
    async startBreak(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            if (isMobileStaffRequest(req)) throw new AppError(403, "Use the staff app to take a break", "FORBIDDEN");
            const staffId = String(req.body?.staff_id || "");
            if (!staffId) throw new AppError(400, "staff_id is required", "VALIDATION_ERROR");
            await assertStaffScope(req, staffId);
            const record = await attendanceService.startBreakForStaff(salonId, staffId, Number(req.body?.minutes), req.body?.note);
            return sendSuccess(res, 200, record, "Break started");
        } catch (err) { return next(err); }
    },

    async endBreak(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            if (isMobileStaffRequest(req)) throw new AppError(403, "Use the staff app to end a break", "FORBIDDEN");
            const staffId = String(req.body?.staff_id || "");
            if (!staffId) throw new AppError(400, "staff_id is required", "VALIDATION_ERROR");
            await assertStaffScope(req, staffId);
            const record = await attendanceService.endBreakForStaff(salonId, staffId);
            return sendSuccess(res, 200, record, "Break ended");
        } catch (err) { return next(err); }
    },

    // Completes a forgotten check-out on an earlier day (see attendanceService.completeMissedCheckOut).
    async completeMissedCheckOut(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const id = String(req.params.id || "").trim();
            const checkOut = String(req.body?.check_out || "").trim();
            if (!id || !checkOut) throw new AppError(400, "id and check_out are required", "VALIDATION_ERROR");
            const existing = await attendanceRepository.findById(id);
            if (!existing) throw new AppError(404, "Attendance not found", "NOT_FOUND");
            await assertStaffScope(req, existing.staff_id);
            // Optional correction of an unfinished break on that day: "end" (with break_end) or "discard" (no break was taken).
            const breakAction = req.body?.break_action;
            if (breakAction !== undefined && breakAction !== "end" && breakAction !== "discard") throw new AppError(400, "break_action must be \"end\" or \"discard\"", "VALIDATION_ERROR");
            if (breakAction === "end" && !String(req.body?.break_end || "").trim()) throw new AppError(400, "break_end is required to end the break", "VALIDATION_ERROR");
            const record = await attendanceService.completeMissedCheckOut(salonId, id, checkOut, typeof req.body?.note === "string" ? req.body.note : undefined,
                { action: breakAction, breakEnd: breakAction === "end" ? String(req.body.break_end).trim() : undefined }, req.user?.userId);
            return sendSuccess(res, 200, record, "Previous check-out completed");
        } catch (err) { return next(err); }
    },

    // ── Activity log and Undo ─────────────────────────────────────────────────

    async listActions(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            if (isMobileStaffRequest(req)) throw new AppError(403, "Use the web app to see the attendance activity log", "FORBIDDEN");
            const date = String(req.query.date || "").trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AppError(400, "date must be YYYY-MM-DD", "VALIDATION_ERROR");
            return sendSuccess(res, 200, await attendanceUndoService.listDay(salonId, date), "Attendance activity fetched");
        } catch (err) { return next(err); }
    },

    async undoAction(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId || !req.user?.userId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            if (isMobileStaffRequest(req)) throw new AppError(403, "Only the web app can undo a punch", "FORBIDDEN");
            const result = await attendanceUndoService.undo(salonId, String(req.params.actionId || ""), req.user.userId);
            emitAttendanceUpdated(salonId);
            return sendSuccess(res, 200, result, result.action === "check_in" ? "Check-in undone" : "Check-out undone");
        } catch (err) { return next(err); }
    },

    // ── Device / Biometric Push ───────────────────────────────────────────────

    async push(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const body = req.body as PushAttendanceBody;
            if (!body.staff_id) throw new AppError(400, "staff_id is required", "VALIDATION_ERROR");
            if (!["in", "out"].includes(body.check_type))
                throw new AppError(400, "check_type must be 'in' or 'out'", "VALIDATION_ERROR");
            if (!["biometric", "qr", "gps"].includes(body.source))
                throw new AppError(400, "source must be biometric, qr, or gps", "VALIDATION_ERROR");
            await assertStaffScope(req, body.staff_id);
            if (isMobileStaffRequest(req)) throw new AppError(403, "Use self attendance to punch", "FORBIDDEN");
            const record = await attendanceService.push(salonId, body, req.user?.userId);
            return sendSuccess(res, 200, record, "Attendance recorded");
        } catch (err) { return next(err); }
    },

    // ── Manual Mark ───────────────────────────────────────────────────────────

    async manualMark(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const body = req.body as ManualMarkBody;
            if (!body.staff_id || !body.date || !body.status)
                throw new AppError(400, "staff_id, date, and status are required", "VALIDATION_ERROR");
            await assertStaffScope(req, body.staff_id);
            const record = await attendanceService.manualMark(salonId, body);
            return sendSuccess(res, 200, record, "Attendance marked");
        } catch (err) { return next(err); }
    },

    // ── Edit record ───────────────────────────────────────────────────────────

    async updateRecord(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const id = String(req.params.id || "").trim();
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const existing = await attendanceRepository.findById(id);
            if (!existing) throw new AppError(404, "Attendance not found", "NOT_FOUND");
            if (existing.salon_id !== req.user?.salonId) throw new AppError(403, "Attendance access denied", "FORBIDDEN");
            const team = await mayCorrectTeam(req);
            if (!team) {
                if (!isMobileStaffRequest(req)) throw new AppError(403, "Attendance access denied", "FORBIDDEN");
                await assertStaffScope(req, existing.staff_id);
                if (req.body.status !== undefined) throw new AppError(403, "Status editing requires attendance permission", "FORBIDDEN");
            }
            const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 500) : "";
            const { reason: _ignored, ...patchBody } = (req.body ?? {}) as UpdateAttendanceBody & { reason?: string };
            const record = await attendanceService.updateRecord(id, patchBody as UpdateAttendanceBody, req.user!.userId, team, { reason: reason || null, via: "owner" });
            return sendSuccess(res, 200, record, "Attendance updated");
        } catch (err) { return next(err); }
    },

    // ── Today dashboard ───────────────────────────────────────────────────────

    async getToday(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            if (isMobileStaffRequest(req)) {
                const state = await staffAttendanceState(req.user!.userId, salonId);
                return sendSuccess(res, 200, {
                    staff: state.record ? [state.record] : [],
                    self_attendance: state,
                }, "Attendance fetched");
            }
            const date = String(req.query.date || "").trim() || undefined;
            if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))
                throw new AppError(400, "date must be YYYY-MM-DD", "VALIDATION_ERROR");
            const data = await attendanceService.getToday(salonId, date);
            return sendSuccess(res, 200, data, "Attendance fetched");
        } catch (err) { return next(err); }
    },

    // ── Single staff, date range (Staff History page) ───────────────────────────

    async getForStaff(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const staffId = String(req.params.staffId);
            await assertStaffScope(req, staffId);
            const data = await attendanceService.getForStaff(staffId, {
                startDate: req.query.start_date ? String(req.query.start_date) : undefined,
                endDate: req.query.end_date ? String(req.query.end_date) : undefined,
                status: req.query.status ? String(req.query.status) : undefined,
                page: req.query.page ? parseInt(String(req.query.page), 10) : undefined,
                limit: req.query.limit ? parseInt(String(req.query.limit), 10) : undefined,
            });
            return sendSuccess(res, 200, data, "Staff attendance fetched");
        } catch (err) { return next(err); }
    },

    // ── Monthly grid ─────────────────────────────────────────────────────────

    async getMonthly(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const year  = parseInt(String(req.query.year  || new Date().getFullYear()), 10);
            const month = parseInt(String(req.query.month || new Date().getMonth() + 1), 10);
            if (isNaN(year) || isNaN(month) || month < 1 || month > 12)
                throw new AppError(400, "Valid year and month (1-12) are required", "VALIDATION_ERROR");
            if (isMobileStaffRequest(req)) throw new AppError(403, "Use your own attendance history", "FORBIDDEN");
            const data = await attendanceService.getMonthly(salonId, year, month);
            return sendSuccess(res, 200, data, "Monthly attendance fetched");
        } catch (err) { return next(err); }
    },

    // ── Date-range view ──────────────────────────────────────────────────────

    async getRange(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const startDate = String(req.query.start_date || "").trim();
            const endDate   = String(req.query.end_date   || "").trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate))
                throw new AppError(400, "start_date and end_date (YYYY-MM-DD) are required", "VALIDATION_ERROR");
            if (isMobileStaffRequest(req)) throw new AppError(403, "Use your own attendance history", "FORBIDDEN");
            const data = await attendanceService.getRange(salonId, startDate, endDate);
            return sendSuccess(res, 200, data, "Attendance range fetched");
        } catch (err) { return next(err); }
    },

    // ── Daily summary ─────────────────────────────────────────────────────────

    async getDailySummary(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const date = String(req.query.date || "").trim() || new Date().toLocaleDateString("en-CA", { timeZone: await getSalonTimezone(salonId) });
            if (isMobileStaffRequest(req)) throw new AppError(403, "Use your own attendance history", "FORBIDDEN");
            const data = await attendanceService.getDailySummary(salonId, date);
            return sendSuccess(res, 200, data, "Daily summary fetched");
        } catch (err) { return next(err); }
    },

    // ── CSV Export ────────────────────────────────────────────────────────────

    async exportCSV(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const year  = parseInt(String(req.query.year  || new Date().getFullYear()), 10);
            const month = parseInt(String(req.query.month || new Date().getMonth() + 1), 10);
            if (isMobileStaffRequest(req)) throw new AppError(403, "Use your own attendance history", "FORBIDDEN");
            const { buffer, filename } = await attendanceService.exportCSV(salonId, year, month);
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
            res.setHeader("Content-Type", "text/csv");
            return res.send(buffer);
        } catch (err) { return next(err); }
    },
};
