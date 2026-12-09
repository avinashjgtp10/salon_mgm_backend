import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { refundsService } from "./refunds.service";

type AuthRequest = Request & { user?: { userId: string; role?: string; salonId?: string | null } };

function context(req: AuthRequest): { userId: string; salonId: string } {
    const userId = req.user?.userId;
    const salonId = req.user?.salonId;
    if (!userId) throw new AppError(401, "Unauthorized", "UNAUTHORIZED");
    if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
    return { userId, salonId };
}

export const refundsController = {
    async report(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const { salonId } = context(req);
            const data = await refundsService.report(salonId, String(req.query.start_date), String(req.query.end_date));
            return sendSuccess(res, 200, data, "Refund report fetched successfully");
        } catch (err) { return next(err); }
    },

    async getForAppointment(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const { salonId } = context(req);
            const data = await refundsService.getForAppointment(salonId, String(req.params.appointmentId));
            return sendSuccess(res, 200, data, "Refunds fetched successfully");
        } catch (err) { return next(err); }
    },

    async create(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const { userId, salonId } = context(req);
            const data = await refundsService.create(salonId, String(req.params.appointmentId), userId, req.body);
            return sendSuccess(res, 201, data, "Refund recorded successfully");
        } catch (err) { return next(err); }
    },
};
