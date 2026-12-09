// Online Booking Page > "Show staff on booking page": which staff the public page may show and auto-assign.
import { Request, Response, NextFunction } from "express";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";

type AuthRequest = Request & { user?: { salonId?: string } };

function salonIdOf(req: AuthRequest): string {
    const salonId = req.user?.salonId;
    if (!salonId) throw new AppError(401, "Not signed in to a salon", "UNAUTHORIZED");
    return salonId;
}

export const staffVisibilityController = {
    /** Active staff with whether the booking page shows them. */
    async list(req: Request, res: Response, next: NextFunction) {
        try {
            const { rows } = await pool.query(
                `SELECT id, first_name, last_name, designation, avatar_url, show_in_online_booking AS visible
                 FROM staff WHERE salon_id = $1 AND is_active = true
                 ORDER BY first_name ASC, last_name ASC`,
                [salonIdOf(req as AuthRequest)]
            );
            sendSuccess(res, 200, rows, "Staff fetched");
        } catch (err) { next(err); }
    },

    /** Body: { hidden_ids: string[] } — everyone listed is hidden, every other active staff member is shown. */
    async save(req: Request, res: Response, next: NextFunction) {
        try {
            const salonId = salonIdOf(req as AuthRequest);
            const hidden = req.body?.hidden_ids;
            if (!Array.isArray(hidden) || hidden.some((id) => typeof id !== "string")) {
                throw new AppError(400, "hidden_ids must be a list of staff ids", "VALIDATION_ERROR");
            }
            await pool.query(
                `UPDATE staff SET show_in_online_booking = NOT (id = ANY($2::uuid[]))
                 WHERE salon_id = $1 AND is_active = true`,
                [salonId, hidden]
            );
            sendSuccess(res, 200, { saved: true }, "Staff visibility saved");
        } catch (err) { next(err); }
    },
};
