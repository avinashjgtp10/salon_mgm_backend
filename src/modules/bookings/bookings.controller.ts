import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";
import { sendSuccess } from "../utils/response.util";
import { bookingsService } from "./bookings.service";
import { bookingVisitsRepository } from "./booking-visits.repository";
import { isVisitId } from "./bookings.validator";
import logger from "../../config/logger";
import { withoutHiddenStaffChoice, withoutStaffList, withoutStaffNames } from "./bookings.staffVisibility";
import { PublicBookingRequest } from "./bookings.types";

export const bookingsController = {
    async getDirectory(_req: Request, res: Response, next: NextFunction) {
        try {
            const result = await bookingsService.getDirectory();
            return sendSuccess(res, 200, result, "Salons fetched successfully");
        } catch (err) {
            return next(err);
        }
    },

    async getDirectoryReviews(_req: Request, res: Response, next: NextFunction) {
        try {
            const result = await bookingsService.getDirectoryReviews();
            return sendSuccess(res, 200, result, "Reviews fetched successfully");
        } catch (err) {
            return next(err);
        }
    },

    async getMarketplaceExtras(req: Request, res: Response, next: NextFunction) {
        try {
            const result = await bookingsService.getMarketplaceExtras(req.params.slug as string);
            return sendSuccess(res, 200, result, "Salon details fetched successfully");
        } catch (err) {
            return next(err);
        }
    },

    async getSalonDetails(req: Request, res: Response, next: NextFunction) {
        try {
            const { salon_id } = req.params;
            if (!salon_id) throw new AppError(400, "Salon ID is required", "VALIDATION_ERROR");
            const details = await bookingsService.getSalonDetails(salon_id as string);
            return sendSuccess(res, 200, withoutStaffList(details), "Salon details fetched successfully");
        } catch (err) {
            return next(err);
        }
    },

    async getSalonBySlug(req: Request, res: Response, next: NextFunction) {
        try {
            const { slug } = req.params;
            if (!slug) throw new AppError(400, "Slug is required", "VALIDATION_ERROR");
            const details = await bookingsService.getSalonBySlug(slug as string, req.query.source === "marketplace");
            return sendSuccess(res, 200, withoutStaffList(details), "Salon details fetched successfully");
        } catch (err) {
            return next(err);
        }
    },

    async getAvailability(req: Request, res: Response, next: NextFunction) {
        try {
            const { salon_id } = req.params;
            const { date, staffId, durationMinutes, serviceIds, serviceStaff } = req.query;
            if (!salon_id || !date) throw new AppError(400, "salon_id and date are required", "VALIDATION_ERROR");
            // Comma-separated, so "any stylist" availability only counts staff
            // who can actually perform what's in the basket.
            const parsedServiceIds = typeof serviceIds === "string" && serviceIds.trim()
                ? serviceIds.split(",").map((s) => s.trim()).filter(Boolean)
                : null;
            // A GET query string can't carry a real array of objects, so a
            // multi-service, per-service-staff request sends it JSON-encoded —
            // already shape-checked in validateAvailabilityQuery.
            const parsedServiceStaff = typeof serviceStaff === "string" && serviceStaff.trim()
                ? (JSON.parse(serviceStaff) as { service_id: string; staff_id?: string }[])
                : null;
            const result = await bookingsService.getAvailability({
                salon_id: salon_id as string,
                date: date as string,
                staffId: staffId ? (staffId as string) : undefined,
                durationMinutes: durationMinutes ? Number(durationMinutes) : undefined,
                serviceIds: parsedServiceIds,
                serviceStaff: parsedServiceStaff,
                homeService: req.query.homeService === "1",
            });
            return sendSuccess(res, 200, result, "Availability fetched successfully");
        } catch (err) {
            return next(err);
        }
    },

    // Always 204: counting is never the customer's problem.
    async recordVisit(req: Request, res: Response) {
        const { salon_id, visit_id, step, from_meta_ad } = req.body;
        try {
            await bookingVisitsRepository.record(salon_id, visit_id, step, from_meta_ad === true);
        } catch (err: any) {
            logger.warn("[booking-visits] visit not counted", { message: err?.message });
        }
        return res.status(204).end();
    },

    async createBooking(req: Request, res: Response, next: NextFunction) {
        try {
            const body = req.body as PublicBookingRequest;
            if (!body.salon_id || !body.service_ids?.length || !body.scheduled_at || !body.client_name || !body.client_phone) {
                throw new AppError(400, "Missing required booking details", "VALIDATION_ERROR");
            }
            const booking = await bookingsService.createBooking(await withoutHiddenStaffChoice(body));
            // Counted here, not in the service, which WhatsApp bookings share. Not awaited: a counting problem must
            // not delay or fail a booking that is already saved.
            const visitId: unknown = req.body?.visit_id;
            if (isVisitId(visitId) && booking?.id) {
                bookingVisitsRepository.markBooked(body.salon_id, visitId, String(booking.id))
                    .catch((err) => logger.warn("[booking-visits] booking not counted", { message: err?.message }));
            }
            return sendSuccess(res, 201, booking, "Booking created successfully");
        } catch (err) {
            return next(err);
        }
    },

    async getManagedBooking(req: Request, res: Response, next: NextFunction) {
        try {
            const appointmentId = req.params.appointmentId as string;
            const token = String(req.query.token || "");
            const appointment = await bookingsService.getManagedAppointment(appointmentId, token);
            return sendSuccess(res, 200, await withoutStaffNames(appointment), "Booking fetched successfully");
        } catch (err) {
            return next(err);
        }
    },

    async cancelManagedBooking(req: Request, res: Response, next: NextFunction) {
        try {
            const appointmentId = req.params.appointmentId as string;
            const token = String(req.body?.token || req.query.token || "");
            const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 500) : null;
            const appointment = await bookingsService.cancelManagedAppointment(appointmentId, token, reason);
            return sendSuccess(res, 200, appointment, "Booking cancelled successfully");
        } catch (err) {
            return next(err);
        }
    },

    async rescheduleManagedBooking(req: Request, res: Response, next: NextFunction) {
        try {
            const appointmentId = req.params.appointmentId as string;
            const token = String(req.body?.token || req.query.token || "");
            const scheduledAt = String(req.body?.scheduled_at || "");
            if (!scheduledAt) throw new AppError(400, "scheduled_at is required", "VALIDATION_ERROR");
            const appointment = await bookingsService.rescheduleManagedAppointment(appointmentId, token, scheduledAt);
            return sendSuccess(res, 200, appointment, "Booking rescheduled successfully");
        } catch (err) {
            return next(err);
        }
    },
};
