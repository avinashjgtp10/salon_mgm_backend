import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { salesService } from "./sales.service";
import { salesImportService } from "./sales.import";
import { CreateSaleBody, UpdateSaleBody, CheckoutSaleBody } from "./sales.types";
import { getSalonId } from "../utils/tenant.util";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string | null } };

export const salesController = {
    async create(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const salonId = await getSalonId(req);
            const body = req.body as Omit<CreateSaleBody, "salon_id">;
            const result = await salesService.create({
                requesterUserId: userId,
                requesterRole: req.user?.role,
                body: { ...body, salon_id: salonId },
            });
            return sendSuccess(res, 201, result, "Sale created successfully");
        } catch (err) { return next(err); }
    },

    async getById(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const id = req.params.id as string;
            const result = await salesService.getById(id);
            return sendSuccess(res, 200, result, "Sale fetched successfully");
        } catch (err) { return next(err); }
    },

    async getInit(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = await getSalonId(req);
            const result = await salesService.init(salonId);
            return sendSuccess(res, 200, result, "Quick sale init data fetched successfully");
        } catch (err) { return next(err); }
    },

    async list(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = await getSalonId(req);
            const sales = await salesService.list({
                salon_id: salonId,
                client_id: req.query.client_id as string,
                status: req.query.status as string,
                staff_id: req.query.staff_id as string,
                start_date: req.query.start_date as string,
                end_date: req.query.end_date as string,
                page: req.query.page ? parseInt(req.query.page as string, 10) : undefined,
                limit: req.query.limit ? parseInt(req.query.limit as string, 10) : undefined,
            });
            return sendSuccess(res, 200, sales, "Sales fetched successfully");
        } catch (err) { return next(err); }
    },

    // ── Service/product line items performed by a single staff member ──────────
    async listItemsByStaff(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = await getSalonId(req);
            const staffId = String(req.params.staffId);
            const items = await salesService.listItemsByStaff(salonId, staffId, {
                item_type: req.query.item_type as string,
                start_date: req.query.start_date as string,
                end_date: req.query.end_date as string,
                page: req.query.page ? parseInt(req.query.page as string, 10) : undefined,
                limit: req.query.limit ? parseInt(req.query.limit as string, 10) : undefined,
            });
            return sendSuccess(res, 200, items, "Staff service history fetched successfully");
        } catch (err) { return next(err); }
    },

    async getDailySummary(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = await getSalonId(req);
            const date = req.query.date as string | undefined;
            const summary = await salesService.getDailySummary(salonId, date);
            return sendSuccess(res, 200, summary, "Sales summary fetched successfully");
        } catch (err) { return next(err); }
    },

    async delete(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = req.params.id as string;
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            if (!id) throw new AppError(400, "id is required", "VALIDATION_ERROR");
            const sale = await salesService.delete(id, userId);
            return sendSuccess(res, 200, sale, "Sale deleted successfully");
        } catch (err) { return next(err); }
    },

    async update(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = req.params.id as string;
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const result = await salesService.update({
                id,
                requesterUserId: userId,
                requesterRole: req.user?.role,
                patch: req.body as UpdateSaleBody,
            });
            return sendSuccess(res, 200, result, "Sale updated successfully");
        } catch (err) { return next(err); }
    },

    async checkout(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            const id = req.params.id as string;
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const sale = await salesService.checkout({
                id,
                requesterUserId: userId,
                requesterRole: req.user?.role,
                body: req.body as CheckoutSaleBody,
            });
            return sendSuccess(res, 200, sale, "Sale checked out successfully");
        } catch (err) { return next(err); }
    },

    // POST /api/v1/sales/import — Bulk Billing Import (historical data migration)
    async import(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const userId = req.user?.userId;
            if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
            const salonId = await getSalonId(req);
            const file = (req as any).file as Express.Multer.File | undefined;
            if (!file) throw new AppError(400, "file is required", "VALIDATION_ERROR");
            const dry_run = String(req.body.dry_run || "").toLowerCase() === "true";
            const batchSize = Math.floor(Number(req.body.batch_size));
            const result = await salesImportService.importSales({
                file: file.buffer,
                filename: file.originalname,
                salonId,
                requesterUserId: userId,
                dry_run,
                batch_size: batchSize > 0 ? batchSize : undefined,
            });
            return sendSuccess(res, 200, result, dry_run ? "Preview generated" : "Import completed");
        } catch (err) { return next(err); }
    },

    async exportSales(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = await getSalonId(req);
            const rawFormat = req.query.format as string;
            const format: "csv" | "excel" | "pdf" =
                rawFormat === "pdf" ? "pdf" : rawFormat === "excel" ? "excel" : "csv";

            const { buffer, contentType, filename } = await salesService.exportSales({
                salon_id: salonId,
                status: req.query.status as string | undefined,
                date: req.query.date as string | undefined,
                format,
            });
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
            res.setHeader("Content-Type", contentType);
            return res.send(buffer);
        } catch (err) { return next(err); }
    }
};

