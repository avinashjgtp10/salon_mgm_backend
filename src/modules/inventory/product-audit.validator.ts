import { NextFunction, Request, Response } from "express";
import { AppError } from "../../middleware/error.middleware";

const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const isUUID = (v: unknown): boolean => typeof v === "string" && UUID_RE.test(v);
const isOptionalUUID = (v: unknown): boolean => v === undefined || v === null || isUUID(v);
const isOptionalString = (v: unknown): boolean =>
    v === undefined || v === null || typeof v === "string";

export const validateCreateProductAudit = (
    req: Request, _res: Response, next: NextFunction,
): void => {
    try {
        const b = req.body;
        if (!isUUID(b.branch_id)) {
            throw new AppError(400, "branch_id is required and must be a UUID", "VALIDATION_ERROR");
        }
        if (typeof b.name !== "string" || b.name.trim().length === 0) {
            throw new AppError(400, "name is required and must be a non-empty string", "VALIDATION_ERROR");
        }
        if (!isOptionalString(b.notes)) {
            throw new AppError(400, "notes must be a string", "VALIDATION_ERROR");
        }
        if (!isOptionalUUID(b.auditor_id)) {
            throw new AppError(400, "auditor_id must be a UUID", "VALIDATION_ERROR");
        }
        if (!isOptionalUUID(b.auditor_staff_id)) {
            throw new AppError(400, "auditor_staff_id must be a UUID", "VALIDATION_ERROR");
        }
        return next();
    } catch (err) { return next(err); }
};

export const validateAddAuditItems = (
    req: Request, _res: Response, next: NextFunction,
): void => {
    try {
        const b = req.body;
        if (!Array.isArray(b.product_ids) || b.product_ids.length === 0) {
            throw new AppError(400, "product_ids must be a non-empty array", "VALIDATION_ERROR");
        }
        for (let i = 0; i < b.product_ids.length; i++) {
            if (!isUUID(b.product_ids[i])) {
                throw new AppError(400, `product_ids[${i}] must be a UUID`, "VALIDATION_ERROR");
            }
        }
        return next();
    } catch (err) { return next(err); }
};

export const validateUpdateAuditItem = (
    req: Request, _res: Response, next: NextFunction,
): void => {
    try {
        const b = req.body;
        if (b.physical_qty !== null && b.physical_qty !== undefined && typeof b.physical_qty !== "number") {
            throw new AppError(400, "physical_qty must be a number or null", "VALIDATION_ERROR");
        }
        if (typeof b.physical_qty === "number" && !(b.physical_qty >= 0)) {
            throw new AppError(400, "physical_qty can't be negative", "VALIDATION_ERROR");
        }
        if (!isOptionalString(b.reason)) {
            throw new AppError(400, "reason must be a string", "VALIDATION_ERROR");
        }
        return next();
    } catch (err) { return next(err); }
};

export const validateSubmitAudit = (
    req: Request, _res: Response, next: NextFunction,
): void => {
    try {
        const b = req.body;
        if (b.items !== undefined) {
            if (!Array.isArray(b.items)) {
                throw new AppError(400, "items must be an array", "VALIDATION_ERROR");
            }
            for (let i = 0; i < b.items.length; i++) {
                const item = b.items[i] ?? {};
                if (!isUUID(item.item_id)) {
                    throw new AppError(400, `items[${i}].item_id must be a UUID`, "VALIDATION_ERROR");
                }
                if (item.physical_qty !== null && item.physical_qty !== undefined && typeof item.physical_qty !== "number") {
                    throw new AppError(400, `items[${i}].physical_qty must be a number or null`, "VALIDATION_ERROR");
                }
                if (typeof item.physical_qty === "number" && !(item.physical_qty >= 0)) {
                    throw new AppError(400, `items[${i}].physical_qty can't be negative`, "VALIDATION_ERROR");
                }
                if (!isOptionalString(item.reason)) {
                    throw new AppError(400, `items[${i}].reason must be a string`, "VALIDATION_ERROR");
                }
                if (item.counted_ago_ms !== undefined && !(typeof item.counted_ago_ms === "number" && Number.isFinite(item.counted_ago_ms) && item.counted_ago_ms >= 0)) {
                    throw new AppError(400, `items[${i}].counted_ago_ms must be zero or more`, "VALIDATION_ERROR");
                }
            }
        }
        return next();
    } catch (err) { return next(err); }
};

export const validateRejectAudit = (
    req: Request, _res: Response, next: NextFunction,
): void => {
    try {
        const b = req.body;
        if (typeof b.reason !== "string" || b.reason.trim().length === 0) {
            throw new AppError(400, "reason is required and must be a non-empty string", "VALIDATION_ERROR");
        }
        if (!isOptionalUUID(b.reviewer_id)) {
            throw new AppError(400, "reviewer_id must be a UUID", "VALIDATION_ERROR");
        }
        if (!isOptionalUUID(b.reviewer_staff_id)) {
            throw new AppError(400, "reviewer_staff_id must be a UUID", "VALIDATION_ERROR");
        }
        return next();
    } catch (err) { return next(err); }
};

export const validateApproveAudit = (
    req: Request, _res: Response, next: NextFunction,
): void => {
    try {
        const b = req.body;
        if (!isOptionalUUID(b.reviewer_id)) {
            throw new AppError(400, "reviewer_id must be a UUID", "VALIDATION_ERROR");
        }
        if (!isOptionalUUID(b.reviewer_staff_id)) {
            throw new AppError(400, "reviewer_staff_id must be a UUID", "VALIDATION_ERROR");
        }
        return next();
    } catch (err) { return next(err); }
};
