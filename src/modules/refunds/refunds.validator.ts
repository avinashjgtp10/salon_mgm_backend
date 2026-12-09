import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = (message: string) => new AppError(400, message, "VALIDATION_ERROR");

export const validateAppointmentId = (req: Request, _res: Response, next: NextFunction) =>
    UUID_RE.test(String(req.params.appointmentId)) ? next() : next(invalid("A valid appointment id is required"));

const isDate = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) && !Number.isNaN(Date.parse(String(v)));

export const validateReportRange = (req: Request, _res: Response, next: NextFunction) =>
    isDate(req.query.start_date) && isDate(req.query.end_date) ? next() : next(invalid("start_date and end_date are required (YYYY-MM-DD)"));

export const validateCreateRefund = (req: Request, _res: Response, next: NextFunction) => {
    const body = req.body ?? {};

    if (!UUID_RE.test(String(body.request_id ?? ""))) return next(invalid("request_id is required"));

    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason) return next(invalid("A reason is required"));
    if (reason.length > 500) return next(invalid("The reason can be at most 500 characters"));

    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 200) {
        return next(invalid("Select at least one item to refund"));
    }
    const keys = new Set<string>();
    for (const item of body.items) {
        if (typeof item?.line_key !== "string" || !item.line_key) return next(invalid("Each item needs a line_key"));
        if (keys.has(item.line_key)) return next(invalid("An item was selected twice"));
        keys.add(item.line_key);
        if (typeof item.quantity !== "number" || !Number.isFinite(item.quantity) || item.quantity <= 0) {
            return next(invalid("Each quantity must be greater than 0"));
        }
    }

    const hasAmount = body.amount !== undefined && body.amount !== null;
    if (hasAmount && (typeof body.amount !== "number" || !Number.isFinite(body.amount) || body.amount < 0.01)) {
        return next(invalid("The refund amount must be greater than 0"));
    }

    if (!Array.isArray(body.payment_methods) || body.payment_methods.length === 0 || body.payment_methods.length > 10) {
        return next(invalid("Choose how the money is being returned"));
    }
    for (const leg of body.payment_methods) {
        const method = typeof leg?.method === "string" ? leg.method.trim() : "";
        if (!method || method.length > 50) return next(invalid("Each refund needs a payment method"));
        if (typeof leg.amount !== "number" || !Number.isFinite(leg.amount) || leg.amount <= 0) {
            return next(invalid("Each payment method amount must be greater than 0"));
        }
    }

    req.body = {
        request_id: String(body.request_id),
        reason,
        items: body.items.map((i: any) => ({ line_key: i.line_key, quantity: i.quantity, restock: i.restock === true })),
        ...(hasAmount ? { amount: Math.round(body.amount * 100) / 100 } : {}),
        payment_methods: body.payment_methods.map((p: any) => ({ method: p.method.trim(), amount: p.amount })),
    };
    return next();
};
