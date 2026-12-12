import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import pool from "../../config/database";
import { payrollService } from "../payroll/payroll.service";
import { staffRequestsService, type Caller } from "./staffRequests.service";
import type { MobileStaffRequest } from "../mobile-staff/mobileStaff.middleware";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string | null } };

const caller = (req: AuthRequest): Caller => {
    const u = req.user;
    if (!u?.salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
    return { userId: u.userId, role: String(u.role ?? ""), salonId: u.salonId };
};
const me = (req: MobileStaffRequest) => {
    if (!req.staff) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
    return req.staff;
};
const wrap = (fn: (req: any, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

// Owner / manager side (web).
export const staffRequestsController = {
    leaveTypes: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.leaveTypes(caller(req).salonId), "Leave types"); }),
    balances: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.balances(caller(req).salonId, String(req.params.staffId)), "Leave balances"); }),
    inbox: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.inbox(caller(req)), "Inbox"); }),
    addLeave: wrap(async (req, res) => {
        const c = caller(req);
        sendSuccess(res, 201, await staffRequestsService.createLeave(c.salonId, String(req.params.staffId), req.body, { byOwner: true, userId: c.userId }), "Leave added");
    }),
    approveLeave: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.decideLeave(caller(req), String(req.params.id), "approve", req.body?.note), "Leave decided"); }),
    rejectLeave: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.decideLeave(caller(req), String(req.params.id), "reject", req.body?.note), "Leave rejected"); }),
    approveCorrection: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.decideCorrection(caller(req), String(req.params.id), "approve"), "Correction approved"); }),
    rejectCorrection: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.decideCorrection(caller(req), String(req.params.id), "reject", req.body?.note), "Correction rejected"); }),
    bulkApprove: wrap(async (req, res) => {
        const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
        if (!ids.length) throw new AppError(400, "ids is required", "VALIDATION_ERROR");
        sendSuccess(res, 200, await staffRequestsService.bulkApproveCorrections(caller(req), ids), "Corrections decided");
    }),
    dismissFlag: wrap(async (req, res) => { await staffRequestsService.dismissLocationFlag(caller(req), String(req.params.id)); sendSuccess(res, 200, null, "Reviewed"); }),
    needsReassigning: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.needsReassigning(caller(req).salonId), "Needs reassigning"); }),
    resolveReassign: wrap(async (req, res) => { await staffRequestsService.resolveReassignment(caller(req).salonId, String(req.params.id)); sendSuccess(res, 200, null, "Done"); }),
    payrollChecklist: wrap(async (req, res) => {
        const start = String(req.query.start_date ?? ""), end = String(req.query.end_date ?? "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new AppError(400, "start_date and end_date are required", "VALIDATION_ERROR");
        sendSuccess(res, 200, await staffRequestsService.pendingForPayroll(caller(req).salonId, start, end), "Payroll checklist");
    }),
};

// Staff app side: every handler reads identity only from req.staff.
export const mobileRequestsController = {
    leaveTypes: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.balances(me(req).salonId, me(req).id), "Leave types with balances"); }),
    myLeaves: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.myLeaves(me(req).id), "Leaves"); }),
    requestLeave: wrap(async (req, res) => { sendSuccess(res, 201, await staffRequestsService.createLeave(me(req).salonId, me(req).id, req.body, { byOwner: false, userId: me(req).userId }), "Leave requested"); }),
    cancelLeave: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.cancelMyLeave(me(req).salonId, me(req).id, String(req.params.id)), "Leave cancelled"); }),
    myCorrections: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.myCorrections(me(req).id), "Corrections"); }),
    requestCorrection: wrap(async (req, res) => { sendSuccess(res, 201, await staffRequestsService.createCorrection(me(req).salonId, me(req).id, req.body), "Correction requested"); }),
    cancelCorrection: wrap(async (req, res) => { sendSuccess(res, 200, await staffRequestsService.cancelMyCorrection(me(req).salonId, me(req).id, String(req.params.id)), "Correction cancelled"); }),

    // Payslips (QA P2-22): only periods the owner has paid, and only the caller's own.
    payslips: wrap(async (req, res) => {
        const { rows } = await pool.query(
            `SELECT id, to_char(period_start::date, 'YYYY-MM-DD') AS period_start, to_char(period_end::date, 'YYYY-MM-DD') AS period_end, payment_date
             FROM payroll_entries WHERE salon_id = $1 AND staff_id = $2 AND status = 'paid' ORDER BY period_start DESC LIMIT 36`, [me(req).salonId, me(req).id]);
        sendSuccess(res, 200, rows, "Payslips");
    }),
    payslipPdf: wrap(async (req, res) => {
        const { rows } = await pool.query(
            `SELECT to_char(period_start::date, 'YYYY-MM-DD') AS period_start, to_char(period_end::date, 'YYYY-MM-DD') AS period_end
             FROM payroll_entries WHERE id = $1 AND salon_id = $2 AND staff_id = $3 AND status = 'paid'`, [String(req.params.id), me(req).salonId, me(req).id]);
        if (!rows[0]) throw new AppError(404, "Payslip not found", "NOT_FOUND");
        const { buffer, filename } = await payrollService.getSalarySlipPdf(me(req).salonId, me(req).id, rows[0].period_start, rows[0].period_end);
        res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
        res.setHeader("Content-Type", "application/pdf");
        res.send(buffer);
    }),
};
