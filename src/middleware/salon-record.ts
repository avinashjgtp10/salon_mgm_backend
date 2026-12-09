import { Request, Response, NextFunction } from "express";
import pool from "../config/database";
import { AppError } from "./error.middleware";
import { AccessUser, assertSalonAccess, canAccessSalon } from "./salon-access";

// "Does the record named in this request belong to a salon the user may access?"
// Must be placed AFTER authMiddleware. Another salon's record answers 404, the same as a
// missing one. An id that is missing or matches nothing passes through, so the route
// keeps giving its own validation or not-found error.

type Table = "appointments" | "sales";
type AuthRequest = Request & { user?: AccessUser };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL: Record<Table, string> = { appointments: "Appointment", sales: "Sale" };

export const requireOwnRecord = (table: Table, pick: (req: Request) => unknown = (req) => req.params.id) =>
    async (req: AuthRequest, _res: Response, next: NextFunction) => {
        try {
            const raw = pick(req);
            const ids = (Array.isArray(raw) ? raw : [raw])
                .map((id) => String(id ?? "").trim())
                .filter((id) => UUID_RE.test(id));
            if (!ids.length) return next();

            const { rows } = await pool.query(
                `SELECT DISTINCT salon_id FROM ${table} WHERE id = ANY($1::uuid[])`,
                [ids],
            );
            for (const row of rows) {
                if (!(await canAccessSalon(req.user, row.salon_id))) {
                    throw new AppError(404, `${LABEL[table]} not found`, "NOT_FOUND");
                }
            }
            return next();
        } catch (err) {
            return next(err);
        }
    };

/** For routes whose `:id` is the salon itself. */
export const requireOwnSalon = async (req: AuthRequest, _res: Response, next: NextFunction) => {
    try {
        await assertSalonAccess(req.user, String(req.params.id ?? "").trim());
        return next();
    } catch (err) {
        return next(err);
    }
};
