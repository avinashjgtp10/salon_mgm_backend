import { NextFunction, Request, Response } from "express";
import { AppError } from "../../middleware/error.middleware";
import { AppointmentStatus } from "./appointments.types";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUUID = (v: unknown) => typeof v === "string" && UUID_RE.test(v);
const isOptionalUUID = (v: unknown) => v === undefined || isUUID(v);
const isOptionalString = (v: unknown) => v === undefined || typeof v === "string";
const isISODatetime = (v: unknown) => typeof v === "string" && !isNaN(new Date(v).getTime());

const VALID_STATUSES: AppointmentStatus[] = [
    "booked", "paid", "partial", "cancelled", "no-show", "deleted",
];

const validateHomeService = (b: Record<string, unknown>) => {
    if (b.is_home_service !== undefined && typeof b.is_home_service !== "boolean")
        throw new AppError(400, "is_home_service must be a boolean", "VALIDATION_ERROR");
    if (b.home_service_address !== null && !isOptionalString(b.home_service_address))
        throw new AppError(400, "home_service_address must be a string", "VALIDATION_ERROR");
    const charge = b.travel_charge;
    if (charge !== undefined && !(typeof charge === "number" && Number.isFinite(charge) && charge >= 0))
        throw new AppError(400, "travel_charge must be a number, 0 or more", "VALIDATION_ERROR");
    const minutes = b.home_service_travel_minutes;
    if (minutes !== undefined && minutes !== null && !(typeof minutes === "number" && Number.isInteger(minutes) && minutes > 0))
        throw new AppError(400, "home_service_travel_minutes must be a positive integer", "VALIDATION_ERROR");
};

export const validateCreateAppointment = (req: Request, _res: Response, next: NextFunction) => {
    try {
        const b = req.body;
        if (!isUUID(b.salon_id))
            throw new AppError(400, "salon_id is required and must be a UUID", "VALIDATION_ERROR");
        if (!isOptionalUUID(b.client_id))
            throw new AppError(400, "client_id must be a UUID", "VALIDATION_ERROR");
        if (!isOptionalUUID(b.staff_id))
            throw new AppError(400, "staff_id must be a UUID", "VALIDATION_ERROR");
        if (!isOptionalUUID(b.service_id))
            throw new AppError(400, "service_id must be a UUID", "VALIDATION_ERROR");
        if (!isISODatetime(b.scheduled_at))
            throw new AppError(400, "scheduled_at is required and must be a valid ISO datetime", "VALIDATION_ERROR");
        if (typeof b.duration_minutes !== "number" || !Number.isInteger(b.duration_minutes) || b.duration_minutes <= 0)
            throw new AppError(400, "duration_minutes is required and must be a positive integer", "VALIDATION_ERROR");
        if (b.status !== undefined && !VALID_STATUSES.includes(b.status))
            throw new AppError(400, `status must be one of: ${VALID_STATUSES.join(", ")}`, "VALIDATION_ERROR");
        if (!isOptionalString(b.notes))
            throw new AppError(400, "notes must be a string", "VALIDATION_ERROR");
        if (!isOptionalString(b.staff_alert))
            throw new AppError(400, "staff_alert must be a string", "VALIDATION_ERROR");
        validateHomeService(b);
        return next();
    } catch (err) { return next(err); }
};

export const validateUpdateAppointment = (req: Request, _res: Response, next: NextFunction) => {
    try {
        const b = req.body;
        if (!isOptionalUUID(b.client_id)) throw new AppError(400, "client_id must be a UUID", "VALIDATION_ERROR");
        if (!isOptionalUUID(b.staff_id)) throw new AppError(400, "staff_id must be a UUID", "VALIDATION_ERROR");
        if (!isOptionalUUID(b.service_id)) throw new AppError(400, "service_id must be a UUID", "VALIDATION_ERROR");
        if (b.scheduled_at !== undefined && !isISODatetime(b.scheduled_at))
            throw new AppError(400, "scheduled_at must be a valid ISO datetime", "VALIDATION_ERROR");
        if (b.duration_minutes !== undefined && (typeof b.duration_minutes !== "number" || b.duration_minutes <= 0))
            throw new AppError(400, "duration_minutes must be a positive integer", "VALIDATION_ERROR");
        if (b.status !== undefined && !VALID_STATUSES.includes(b.status))
            throw new AppError(400, `status must be one of: ${VALID_STATUSES.join(", ")}`, "VALIDATION_ERROR");
        if (!isOptionalString(b.notes)) throw new AppError(400, "notes must be a string", "VALIDATION_ERROR");
        if (!isOptionalString(b.staff_alert)) throw new AppError(400, "staff_alert must be a string", "VALIDATION_ERROR");
        validateHomeService(b);
        // An existing appointment can't switch between salon and Home Service.
        delete b.is_home_service;
        return next();
    } catch (err) { return next(err); }
};

export const validateCheckoutAppointment = (req: Request, _res: Response, next: NextFunction) => {
    try {
        const b = req.body;
        // items is optional — when omitted, appointmentsService.checkout() derives
        // them from the appointment's own saved services/products/etc (or, if a
        // payment already auto-created a sale, from that sale directly). Only
        // validate shape when the caller actually sent items.
        if (b.items !== undefined && !Array.isArray(b.items))
            throw new AppError(400, "items must be an array", "VALIDATION_ERROR");
        const VALID_ITEM_TYPES = ["service", "product", "membership", "gift_card"];
        for (const [i, item] of (b.items ?? []).entries()) {
            if (!VALID_ITEM_TYPES.includes(item.item_type))
                throw new AppError(400, `items[${i}].item_type is invalid`, "VALIDATION_ERROR");
            if (typeof item.name !== "string" || item.name.trim().length === 0)
                throw new AppError(400, `items[${i}].name is required`, "VALIDATION_ERROR");
            if (typeof item.quantity !== "number" || item.quantity <= 0)
                throw new AppError(400, `items[${i}].quantity must be positive`, "VALIDATION_ERROR");
            if (typeof item.unit_price !== "number" || item.unit_price < 0)
                throw new AppError(400, `items[${i}].unit_price must be non-negative`, "VALIDATION_ERROR");
        }
        return next();
    } catch (err) { return next(err); }
};

const VALID_ITEM_STATUSES = ["in_progress", "completed"] as const;

// Staff handoff workflow — PATCH .../items/:itemId/status only ever moves a
// row FORWARD (pending -> in_progress -> completed); "pending" is never a
// valid target here, it's only the implicit starting point.
export const validateUpdateItemStatus = (req: Request, _res: Response, next: NextFunction) => {
    try {
        const b = req.body;
        if (!VALID_ITEM_STATUSES.includes(b.status))
            throw new AppError(400, `status must be one of: ${VALID_ITEM_STATUSES.join(", ")}`, "VALIDATION_ERROR");
        return next();
    } catch (err) { return next(err); }
};

export const validateHandoffItem = (req: Request, _res: Response, next: NextFunction) => {
    try {
        const b = req.body;
        if (!isUUID(b.to_staff_id))
            throw new AppError(400, "to_staff_id is required and must be a UUID", "VALIDATION_ERROR");
        return next();
    } catch (err) { return next(err); }
};
