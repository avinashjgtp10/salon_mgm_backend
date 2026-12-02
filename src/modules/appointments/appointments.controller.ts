import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { appointmentsService } from "./appointments.service";
import { CreateAppointmentBody, UpdateAppointmentBody, CancelAppointmentBody } from "./appointments.types";
import pool from "../../config/database";
import { heldStockForAppointments } from "../inventory/sale-stock";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string | null } };

// Product stock goes back unless the request says otherwise, so an app that sends nothing still gets it back.
const restoreStockFrom = (value: unknown): boolean => value !== false && value !== "false";

export const appointmentsController = {

    async create(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const salonId = req.user?.salonId;
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const body = req.body as CreateAppointmentBody;
            body.salon_id = salonId; // enforce JWT value — never trust client-supplied salon_id
            const appointment = await appointmentsService.create({
                requesterUserId: userId, requesterRole: req.user?.role, body,
            });
            return sendSuccess(res, 201, appointment, "Appointment created successfully");
        } catch (err) { return next(err); }
    },

    async getById(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const id = String(req.params.id || "").trim();
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const appointment = await appointmentsService.getById(id);
            return sendSuccess(res, 200, appointment, "Appointment fetched successfully");
        } catch (err) { return next(err); }
    },

    async list(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
            const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || "50"), 10) || 50));
            const filters = {
                salonId,
                clientId: String(req.query.client_id || "").trim() || undefined,
                date: String(req.query.date || "").trim() || undefined,
                staffId: String(req.query.staff_id || "").trim() || undefined,
                status: String(req.query.status || "").trim() || undefined,
                startDate: String(req.query.start_date || "").trim() || undefined,
                endDate: String(req.query.end_date || "").trim() || undefined,
                page,
                limit,
            };
            const result = await appointmentsService.list(filters);
            return sendSuccess(res, 200, result, "Appointments fetched successfully");
        } catch (err) { return next(err); }
    },

    async update(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = String(req.params.id || "").trim();
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const appointment = await appointmentsService.update({
                appointmentId: id, requesterUserId: userId,
                requesterRole: req.user?.role, patch: req.body as UpdateAppointmentBody,
            });
            return sendSuccess(res, 200, appointment, "Appointment updated successfully");
        } catch (err) { return next(err); }
    },

    async cancel(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = String(req.params.id || "").trim();
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const appointment = await appointmentsService.cancel({
                appointmentId: id, requesterUserId: userId,
                body: req.body as CancelAppointmentBody,
                // A client cancelling their own booking can't decide what happens to the salon's stock.
                restoreStock: req.user?.role === "client" || restoreStockFrom(req.body?.restore_stock),
            });
            return sendSuccess(res, 200, appointment, "Appointment cancelled successfully");
        } catch (err) { return next(err); }
    },

    async delete(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = String(req.params.id || "").trim();
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const appointment = await appointmentsService.delete(id, userId, restoreStockFrom(req.query?.restore_stock));
            return sendSuccess(res, 200, appointment, "Appointment deleted successfully");
        } catch (err) { return next(err); }
    },

    // What deleting or cancelling these appointments would put back into stock (shown in the confirm popups).
    async heldStock(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((id: unknown) => String(id).trim()) : [];
            if (!ids.length || ids.length > 500 || !ids.every((id: string) => /^[0-9a-f-]{36}$/i.test(id))) {
                throw new AppError(400, "ids must be 1 to 500 appointment ids", "VALIDATION_ERROR");
            }
            return sendSuccess(res, 200, await heldStockForAppointments(pool, ids, salonId), "Held stock fetched");
        } catch (err) { return next(err); }
    },

    async bulkDelete(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const ids = Array.isArray(req.body?.ids)
                ? [...new Set(req.body.ids.map((id: unknown) => String(id).trim()).filter(Boolean))]
                : [];
            if (ids.length === 0) throw new AppError(400, "ids must be a non-empty array", "VALIDATION_ERROR");
            const result = await appointmentsService.bulkDelete(ids as string[], userId, restoreStockFrom(req.body?.restore_stock));
            return sendSuccess(res, 200, result, `${result.deleted.length} appointment(s) deleted`);
        } catch (err) { return next(err); }
    },

    async checkout(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = String(req.params.id || "").trim();
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const { items, discount_amount, tip_amount, tip_added_to_salon, tip_breakdown, tax_amount, payment_method, notes } = req.body;
            const result = await appointmentsService.checkout({
                appointmentId: id, requesterUserId: userId, requesterRole: req.user?.role,
                saleItems: items, discount_amount, tip_amount, tip_added_to_salon, tip_breakdown, tax_amount, payment_method, notes,
            });
            return sendSuccess(res, 200, result, "Appointment checked out and sale created");
        } catch (err) { return next(err); }
    },

    async updateItemStatus(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const salonId = req.user?.salonId;
            const id = String(req.params.id || "").trim();
            const itemId = String(req.params.itemId || "").trim();
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const appointment = await appointmentsService.updateItemStatus({
                appointmentId: id, itemId, salonId, status: req.body.status,
                requesterRole: req.user?.role,
            });
            return sendSuccess(res, 200, appointment, "Service status updated successfully");
        } catch (err) { return next(err); }
    },

    async handoffItem(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const salonId = req.user?.salonId;
            const id = String(req.params.id || "").trim();
            const itemId = String(req.params.itemId || "").trim();
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const appointment = await appointmentsService.handoffItem({
                appointmentId: id, itemId, salonId, toStaffId: req.body.to_staff_id,
                requesterUserId: userId, requesterRole: req.user?.role,
            });
            return sendSuccess(res, 200, appointment, "Service handed off successfully");
        } catch (err) { return next(err); }
    },

    async getReceiptPdf(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            const id = String(req.params.id || "").trim();
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const { buffer, filename } = await appointmentsService.getReceiptPdf(id, salonId);
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
            res.setHeader("Content-Type", "application/pdf");
            return res.send(buffer);
        } catch (err) { return next(err); }
    },

    async exportAppointments(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = req.user?.salonId;
            if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
            const format = (req.query.format as string) === "excel" ? "excel" : "csv";
            const { buffer, contentType, filename } = await appointmentsService.exportAppointments({
                salon_id: salonId,
                status: req.query.status as string | undefined,
                start_date: req.query.start_date as string | undefined,
                end_date: req.query.end_date as string | undefined,
                format,
            });
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
            res.setHeader("Content-Type", contentType);
            return res.send(buffer);
        } catch (err) { return next(err); }
    },
};
