// ============================================================
// SalonOx — Public booking: request validation
// ============================================================
//
// POST /api/v1/bookings is the only unauthenticated write endpoint in the
// product: anyone with a salon's booking link can reach it, and every call
// creates a client record and an appointment. It previously ran on nothing but
// five presence checks in the controller, so a malformed or hostile payload got
// as far as the database before anything objected.
//
// Everything here is shape/format only — whether the *time* is bookable, the
// stylist is eligible, or the salon is published are business rules decided in
// bookings.service.ts against live data, not here.

import { Request, Response, NextFunction } from "express";
import { AppError } from "../../middleware/error.middleware";
import { MIN_ADDRESS_LENGTH, MAX_ADDRESS_LENGTH } from "./homeServiceBooking";
import { readHomeLocation } from "./homeServiceLocation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Deliberately permissive: rejects obvious non-addresses, doesn't adjudicate
// RFC 5322. SMTP gets the final say.
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

// A booking can legitimately bundle several services, but not dozens — a large
// array is either a bug or someone probing. 20 is far above real usage.
const MAX_SERVICES_PER_BOOKING = 20;
const MAX_NOTES_LENGTH = 1000;
const MAX_NAME_LENGTH = 120;

const fail = (message: string): never => {
  throw new AppError(400, message, "VALIDATION_ERROR");
};

const isNonEmptyString = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;

const VISIT_STEPS = ["visit", "services", "confirm"];

/** True for a booking page's visit ID. */
export const isVisitId = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

// "booked" is not a step the browser may report: only the server records it, once the appointment is saved.
export const validateBookingVisit = (req: Request, _res: Response, next: NextFunction) => {
  try {
    const b = req.body ?? {};
    if (!isVisitId(b.salon_id)) fail("salon_id must be a valid UUID");
    if (!isVisitId(b.visit_id)) fail("visit_id must be a valid UUID");
    if (!VISIT_STEPS.includes(b.step)) fail("step must be visit, services or confirm");
    return next();
  } catch (err) {
    return next(err);
  }
};

export const validateCreateBooking = (req: Request, _res: Response, next: NextFunction) => {
  try {
    const b = req.body ?? {};

    // ── Salon ────────────────────────────────────────────────────────────────
    if (!isNonEmptyString(b.salon_id) || !UUID_RE.test(b.salon_id.trim())) {
      fail("salon_id must be a valid UUID");
    }

    // ── Services ─────────────────────────────────────────────────────────────
    if (!Array.isArray(b.service_ids) || b.service_ids.length === 0) {
      fail("service_ids must be a non-empty array");
    }
    if (b.service_ids.length > MAX_SERVICES_PER_BOOKING) {
      fail(`A booking cannot contain more than ${MAX_SERVICES_PER_BOOKING} services`);
    }
    if (!b.service_ids.every((id: unknown) => isNonEmptyString(id) && UUID_RE.test(id.trim()))) {
      fail("Each service_id must be a valid UUID");
    }
    // Duplicates would double-count duration and price against one appointment.
    if (new Set(b.service_ids.map((id: string) => id.trim().toLowerCase())).size !== b.service_ids.length) {
      fail("service_ids must not contain duplicates");
    }

    // ── Staff (optional — absent means "any available stylist") ───────────────
    if (b.staff_id !== undefined && b.staff_id !== null && b.staff_id !== "") {
      if (!isNonEmptyString(b.staff_id) || !UUID_RE.test(b.staff_id.trim())) {
        fail("staff_id must be a valid UUID when provided");
      }
    }

    // ── Per-service staff (optional — lets each service carry its own
    // stylist, or "any available" for that one service) ───────────────────────
    if (b.service_staff !== undefined && b.service_staff !== null) {
      if (!Array.isArray(b.service_staff)) fail("service_staff must be an array");
      const seen = new Set<string>();
      for (const row of b.service_staff) {
        if (!row || typeof row !== "object") fail("Each service_staff entry must be an object");
        if (!isNonEmptyString(row.service_id) || !UUID_RE.test(row.service_id.trim())) {
          fail("Each service_staff entry needs a valid service_id");
        }
        const key = row.service_id.trim().toLowerCase();
        if (seen.has(key)) fail("service_staff must not repeat a service_id");
        seen.add(key);
        if (!b.service_ids.some((id: string) => id.trim().toLowerCase() === key)) {
          fail("service_staff references a service_id not present in service_ids");
        }
        if (row.staff_id !== undefined && row.staff_id !== null && row.staff_id !== "") {
          if (!isNonEmptyString(row.staff_id) || !UUID_RE.test(row.staff_id.trim())) {
            fail("service_staff.staff_id must be a valid UUID when provided");
          }
        }
      }
    }

    // ── Chosen lengths (only for services sold in several) ───────────────────
    if (b.service_options !== undefined && b.service_options !== null) {
      if (!Array.isArray(b.service_options)) fail("service_options must be an array");
      const seen = new Set<string>();
      for (const row of b.service_options) {
        if (!row || typeof row !== "object" || !isNonEmptyString(row.service_id)) fail("Each service_options entry needs a service_id");
        const key = row.service_id.trim().toLowerCase();
        if (seen.has(key)) fail("service_options must not repeat a service_id");
        seen.add(key);
        if (!b.service_ids.some((id: string) => id.trim().toLowerCase() === key)) {
          fail("service_options references a service_id not present in service_ids");
        }
        if (!Number.isInteger(row.duration) || row.duration <= 0 || row.duration > 24 * 60) {
          fail("service_options.duration must be between 1 and 1440 minutes");
        }
      }
    }

    // ── When ─────────────────────────────────────────────────────────────────
    if (!isNonEmptyString(b.scheduled_at)) fail("scheduled_at is required");
    const when = new Date(b.scheduled_at);
    if (Number.isNaN(when.getTime())) fail("scheduled_at must be a valid ISO 8601 date-time");
    // A sanity ceiling only. "Too far ahead" per the salon's own max-advance
    // setting is enforced in the service, against that salon's configuration.
    const tenYears = Date.now() + 10 * 365 * 24 * 60 * 60 * 1000;
    if (when.getTime() > tenYears) fail("scheduled_at is unreasonably far in the future");

    // ── Customer ─────────────────────────────────────────────────────────────
    if (!isNonEmptyString(b.client_name)) fail("client_name is required");
    if (b.client_name.trim().length > MAX_NAME_LENGTH) {
      fail(`client_name must be ${MAX_NAME_LENGTH} characters or fewer`);
    }

    if (!isNonEmptyString(b.client_phone)) fail("client_phone is required");
    const phoneDigits = String(b.client_phone).replace(/\D/g, "");
    if (phoneDigits.length < 7 || phoneDigits.length > 15) {
      fail("client_phone must contain between 7 and 15 digits");
    }

    // Email is optional; one that is given must look like an address. Left out, it is stored as "".
    const email = typeof b.client_email === "string" ? b.client_email.trim() : b.client_email ?? "";
    if (email !== "" && (typeof email !== "string" || !EMAIL_RE.test(email))) {
      fail("client_email must be a valid email address");
    }
    b.client_email = email;

    if (b.notes !== undefined && b.notes !== null) {
      if (typeof b.notes !== "string") fail("notes must be a string");
      if (b.notes.length > MAX_NOTES_LENGTH) {
        fail(`notes must be ${MAX_NOTES_LENGTH} characters or fewer`);
      }
    }

    if (b.home_service !== undefined && typeof b.home_service !== "boolean") {
      fail("home_service must be true or false");
    }
    if (b.home_service === true) {
      const address = typeof b.home_service_address === "string" ? b.home_service_address.trim() : "";
      if (address.length < MIN_ADDRESS_LENGTH) fail("Please enter your full address for a home service");
      if (address.length > MAX_ADDRESS_LENGTH) fail(`The address must be ${MAX_ADDRESS_LENGTH} characters or fewer`);
      // Required here, at the public API: WhatsApp bookings have no map and don't pass through this.
      const pin = readHomeLocation(b.home_location);
      if ("error" in pin) fail(pin.error);
      else b.home_location = pin.location;
    } else {
      delete b.home_location;
      delete b.home_service_address;
    }

    if (b.client_gender !== undefined && b.client_gender !== null && b.client_gender !== "") {
      if (!["male", "female", "other"].includes(String(b.client_gender).toLowerCase())) {
        fail("client_gender must be male, female or other");
      }
    }

    return next();
  } catch (err) {
    return next(err);
  }
};

// ── Availability query ────────────────────────────────────────────────────────
// Public and uncached, so it's worth keeping the inputs tight: this endpoint
// fans out into several date-range queries per call.
export const validateAvailabilityQuery = (req: Request, _res: Response, next: NextFunction) => {
  try {
    const { salon_id } = req.params;
    const { date, staffId, durationMinutes, serviceStaff } = req.query;

    if (!salon_id || !UUID_RE.test(String(salon_id))) fail("salon_id must be a valid UUID");
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) fail("date must be in YYYY-MM-DD format");
    if (Number.isNaN(new Date(`${date}T00:00:00Z`).getTime())) fail("date is not a real calendar date");

    if (staffId !== undefined && !UUID_RE.test(String(staffId))) {
      fail("staffId must be a valid UUID when provided");
    }
    if (durationMinutes !== undefined) {
      const n = Number(durationMinutes);
      if (!Number.isFinite(n) || n <= 0 || n > 24 * 60) {
        fail("durationMinutes must be between 1 and 1440");
      }
    }

    if (serviceStaff !== undefined) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(serviceStaff));
      } catch {
        fail("serviceStaff must be valid JSON");
      }
      if (!Array.isArray(parsed) || parsed.length === 0) {
        fail("serviceStaff must be a non-empty array");
      }
      if ((parsed as any[]).length > MAX_SERVICES_PER_BOOKING) {
        fail(`serviceStaff cannot contain more than ${MAX_SERVICES_PER_BOOKING} services`);
      }
      const seen = new Set<string>();
      for (const row of parsed as any[]) {
        if (!row || typeof row !== "object" || !isNonEmptyString(row.service_id) || !UUID_RE.test(row.service_id.trim())) {
          fail("Each serviceStaff entry needs a valid service_id");
        }
        const key = row.service_id.trim().toLowerCase();
        if (seen.has(key)) fail("serviceStaff must not repeat a service_id");
        seen.add(key);
        if (row.staff_id !== undefined && row.staff_id !== null && row.staff_id !== "") {
          if (!isNonEmptyString(row.staff_id) || !UUID_RE.test(row.staff_id.trim())) {
            fail("serviceStaff.staff_id must be a valid UUID when provided");
          }
        }
        if (row.duration !== undefined && (!Number.isInteger(row.duration) || row.duration <= 0 || row.duration > 24 * 60)) {
          fail("serviceStaff.duration must be between 1 and 1440 minutes");
        }
      }
    }

    return next();
  } catch (err) {
    return next(err);
  }
};

// ── Manage-booking bodies ─────────────────────────────────────────────────────

export const validateManageToken = (req: Request, _res: Response, next: NextFunction) => {
  try {
    const { appointmentId } = req.params;
    if (!appointmentId || !UUID_RE.test(String(appointmentId))) {
      fail("appointmentId must be a valid UUID");
    }
    const token = String(req.body?.token || req.query?.token || "");
    // The signature itself is verified in the service; this only rejects
    // obviously malformed input before any lookup happens.
    if (!/^[0-9a-f]{64}$/i.test(token)) fail("A valid management token is required");
    return next();
  } catch (err) {
    return next(err);
  }
};

export const validateReschedule = (req: Request, _res: Response, next: NextFunction) => {
  try {
    if (!isNonEmptyString(req.body?.scheduled_at)) fail("scheduled_at is required");
    if (Number.isNaN(new Date(req.body.scheduled_at).getTime())) {
      fail("scheduled_at must be a valid ISO 8601 date-time");
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

export const validateCancel = (req: Request, _res: Response, next: NextFunction) => {
  try {
    if (req.body?.reason !== undefined && req.body.reason !== null) {
      if (typeof req.body.reason !== "string") fail("reason must be a string");
      if (req.body.reason.length > 500) fail("reason must be 500 characters or fewer");
    }
    return next();
  } catch (err) {
    return next(err);
  }
};
