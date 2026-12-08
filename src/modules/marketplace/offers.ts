// Online Booking Page > Offers. Shown on the public booking page while active and in date.
import { Request, Response, NextFunction } from "express";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { uploadAvatarToS3 } from "../utils/avatar.upload";

export const MAX_OFFERS = 20;

// Dates go out as "YYYY-MM-DD" text, so no time zone can shift them by a day.
const COLUMNS = `id, name, details, image_url, is_active,
  to_char(valid_from, 'YYYY-MM-DD') AS valid_from, to_char(valid_until, 'YYYY-MM-DD') AS valid_until`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The form arrives as multipart text. */
export function parseOffer(body: any) {
    const bad = (message: string) => new AppError(400, message, "VALIDATION_ERROR");
    const name = String(body?.name ?? "").trim();
    const details = String(body?.details ?? "").trim();
    if (!name || name.length > 100) throw bad("Offer name is required (up to 100 characters)");
    if (!details || details.length > 300) throw bad("Discount details are required (up to 300 characters)");
    const date = (value: unknown): string | null => {
        const text = String(value ?? "").trim();
        if (!text) return null;
        if (!DATE_RE.test(text) || Number.isNaN(Date.parse(text))) throw bad("Dates must be like 2026-12-31");
        return text;
    };
    const validFrom = date(body?.valid_from);
    const validUntil = date(body?.valid_until);
    if (validFrom && validUntil && validUntil < validFrom) throw bad("The end date is before the start date");
    return { name, details, validFrom, validUntil, isActive: String(body?.is_active ?? "true") !== "false" };
}

/** Active offers valid on `today` (the salon's own date). Empty until the table exists. */
export async function findLiveOffers(salonId: string, today: string) {
    try {
        const { rows } = await pool.query(
            `SELECT ${COLUMNS} FROM marketplace_offers
             WHERE salon_id = $1 AND is_active = true
               AND (valid_from IS NULL OR valid_from <= $2::date)
               AND (valid_until IS NULL OR valid_until >= $2::date)
             ORDER BY created_at DESC`,
            [salonId, today]
        );
        return rows;
    } catch (err: any) {
        if (err?.code === "42P01") return [];
        throw err;
    }
}

type AuthRequest = Request & { user?: { salonId?: string } };

function salonIdOf(req: AuthRequest): string {
    const salonId = req.user?.salonId;
    if (!salonId) throw new AppError(403, "Salon context required", "NO_SALON_CONTEXT");
    return salonId;
}

const storeImage = async (req: AuthRequest, salonId: string): Promise<string | null> => {
    const file = (req as any).file as Express.Multer.File | undefined;
    return file ? uploadAvatarToS3(file.path, `${salonId}-offer-${Date.now()}`, file.mimetype, "offers") : null;
};

export const offersController = {
    async list(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const { rows } = await pool.query(
                `SELECT ${COLUMNS} FROM marketplace_offers WHERE salon_id = $1 ORDER BY created_at DESC`,
                [salonIdOf(req)]
            );
            return sendSuccess(res, 200, rows, "Offers fetched");
        } catch (err) { return next(err); }
    },

    async create(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = salonIdOf(req);
            const o = parseOffer(req.body);
            const { rows: count } = await pool.query(`SELECT COUNT(*)::int AS n FROM marketplace_offers WHERE salon_id = $1`, [salonId]);
            if (count[0].n >= MAX_OFFERS) throw new AppError(400, `Maximum of ${MAX_OFFERS} offers allowed`, "LIMIT_EXCEEDED");
            const { rows } = await pool.query(
                `INSERT INTO marketplace_offers (salon_id, name, details, valid_from, valid_until, is_active, image_url)
                 VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${COLUMNS}`,
                [salonId, o.name, o.details, o.validFrom, o.validUntil, o.isActive, await storeImage(req, salonId)]
            );
            return sendSuccess(res, 201, rows[0], "Offer added");
        } catch (err) { return next(err); }
    },

    async update(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const salonId = salonIdOf(req);
            const o = parseOffer(req.body);
            // No new file keeps the picture the offer already has.
            const { rows } = await pool.query(
                `UPDATE marketplace_offers SET name = $3, details = $4, valid_from = $5, valid_until = $6, is_active = $7,
                        image_url = COALESCE($8, image_url), updated_at = NOW()
                 WHERE id = $1 AND salon_id = $2 RETURNING ${COLUMNS}`,
                [req.params.offerId, salonId, o.name, o.details, o.validFrom, o.validUntil, o.isActive, await storeImage(req, salonId)]
            );
            if (!rows[0]) throw new AppError(404, "Offer not found", "NOT_FOUND");
            return sendSuccess(res, 200, rows[0], "Offer saved");
        } catch (err) { return next(err); }
    },

    async remove(req: AuthRequest, res: Response, next: NextFunction) {
        try {
            const { rowCount } = await pool.query(
                `DELETE FROM marketplace_offers WHERE id = $1 AND salon_id = $2`,
                [req.params.offerId, salonIdOf(req)]
            );
            if (!rowCount) throw new AppError(404, "Offer not found", "NOT_FOUND");
            return sendSuccess(res, 200, null, "Offer deleted");
        } catch (err) { return next(err); }
    },
};
