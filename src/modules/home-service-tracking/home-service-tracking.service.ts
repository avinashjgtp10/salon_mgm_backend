import { AppError } from "../../middleware/error.middleware";
import logger from "../../config/logger";
import { getIO, salonRoom } from "../../config/socket";
import { homeServiceTrackingRepository as repo, type TrackedAppointment } from "./home-service-tracking.repository";
import type { Actor, LiveLocation, LocationPing, StoredPing } from "./home-service-tracking.types";

/**
 * A booking stops being trackable the moment it is finished or called off.
 * "paid" is how a completed visit is recorded (see AppointmentStatus); the
 * rest are the ways one ends without happening.
 */
const FINISHED_STATUSES = new Set(["paid"]);
const CALLED_OFF_STATUSES = new Set(["cancelled", "no-show", "deleted"]);

/** Past this, the newest ping is history, not a live position. */
const STALE_AFTER_MS = 3 * 60_000;

/** Enough points for a visit of a couple of hours at one ping every 15s. */
const TRAIL_LIMIT = 500;

const EARTH_RADIUS_M = 6_371_000;

/** Straight-line distance. Good enough for "how far away are they". */
function haversineM(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLon / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h))));
}

const isNum = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Rejects anything that is not a real coordinate, rather than storing NaN. */
function readPing(body: any): LocationPing {
  const latitude = Number(body?.latitude ?? body?.lat);
  const longitude = Number(body?.longitude ?? body?.lng);

  if (!isNum(latitude) || latitude < -90 || latitude > 90) {
    throw new AppError(400, "A valid latitude is required", "INVALID_LATITUDE");
  }
  if (!isNum(longitude) || longitude < -180 || longitude > 180) {
    throw new AppError(400, "A valid longitude is required", "INVALID_LONGITUDE");
  }

  const optional = (value: unknown, min: number, max: number): number | null => {
    if (value === undefined || value === null || value === "") return null;
    const parsed = Number(value);
    return isNum(parsed) && parsed >= min && parsed <= max ? parsed : null;
  };

  const recordedAt = body?.recordedAt ?? body?.recorded_at;
  const when = recordedAt ? new Date(String(recordedAt)) : null;

  return {
    latitude,
    longitude,
    accuracyM: optional(body?.accuracyM ?? body?.accuracy, 0, 100_000),
    headingDeg: optional(body?.headingDeg ?? body?.heading, 0, 360),
    speedMps: optional(body?.speedMps ?? body?.speed, 0, 1_000),
    // A phone with a wrong clock must not file a ping in the future or in
    // 1970; an unusable timestamp falls back to arrival time.
    recordedAt:
      when && !Number.isNaN(when.getTime()) && when.getTime() <= Date.now() + 60_000
        ? when.toISOString()
        : null,
  };
}

/** The booking, checked against the caller's salon and the Home Service rule. */
async function loadForSalon(appointmentId: string, salonId: string): Promise<TrackedAppointment> {
  const appointment = await repo.findAppointment(appointmentId);

  // Same answer for "does not exist" and "belongs to another salon": the
  // difference would tell an outsider which booking ids are real.
  if (!appointment || appointment.salonId !== salonId) {
    throw new AppError(404, "Appointment not found", "APPOINTMENT_NOT_FOUND");
  }
  if (!appointment.isHomeService) {
    throw new AppError(
      400,
      "Location tracking is only available for Home Service bookings",
      "NOT_HOME_SERVICE",
    );
  }
  return appointment;
}

function stoppedReason(
  appointment: TrackedAppointment,
  latest: StoredPing | null,
): LiveLocation["stoppedReason"] {
  if (FINISHED_STATUSES.has(appointment.status)) return "finished";
  if (CALLED_OFF_STATUSES.has(appointment.status)) return "cancelled";
  if (!latest) return "no-pings";
  if (Date.now() - new Date(latest.recordedAt).getTime() > STALE_AFTER_MS) return "stale";
  return null;
}

export const homeServiceTrackingService = {
  /**
   * Stores one ping from the assigned staff member and pushes it to whoever is
   * watching.
   *
   * Only the staff member on the booking may send. An owner or a manager
   * cannot post a position for someone else, which would make the trail
   * evidence of nothing.
   */
  async record(actor: Actor, appointmentId: string, body: unknown) {
    const appointment = await loadForSalon(appointmentId, actor.salonId);

    if (FINISHED_STATUSES.has(appointment.status) || CALLED_OFF_STATUSES.has(appointment.status)) {
      // The phone is told plainly so it can stop its watcher, rather than
      // retrying a booking that will never accept another ping.
      throw new AppError(409, "This booking is no longer in progress", "TRACKING_CLOSED");
    }

    const staffId = await repo.findStaffIdForUser(actor.userId, actor.salonId);
    const assigned =
      !!staffId &&
      (appointment.staffId === staffId || appointment.serviceStaffIds.includes(staffId));

    if (!assigned) {
      throw new AppError(
        403,
        "Only the staff member assigned to this booking can share their location",
        "NOT_ASSIGNED_STAFF",
      );
    }

    const ping = readPing(body);
    const stored = await repo.insertPing(appointmentId, actor.salonId, actor.userId, ping);

    const distanceM = appointment.destination ? haversineM(stored, appointment.destination) : null;

    // Owners and managers watching the booking see it move. Staff rooms get
    // nothing: a staff member has no reason to watch a colleague travel.
    try {
      getIO().to(salonRoom(actor.salonId)).emit("home_service:location", {
        appointmentId,
        staffUserId: actor.userId,
        ...stored,
        distanceM,
      });
    } catch (err: any) {
      // A socket that is not up must never fail the write — the next GET still
      // returns this ping.
      logger.debug(`home_service:location emit skipped: ${err?.message ?? err}`);
    }

    return { recordedAt: stored.recordedAt, distanceM };
  },

  /** The live position, the trail so far, and why it stopped if it has. */
  async live(actor: Actor, appointmentId: string): Promise<LiveLocation> {
    const appointment = await loadForSalon(appointmentId, actor.salonId);

    const trail = await repo.findTrail(appointmentId, TRAIL_LIMIT);
    const latest = trail.length ? trail[trail.length - 1] : null;
    const reason = stoppedReason(appointment, latest);

    return {
      appointmentId,
      latest,
      trail,
      staff: {
        userId: await repo.findLastStaffUserId(appointmentId),
        name: appointment.staffName,
      },
      destination: appointment.destination,
      distanceM: latest && appointment.destination ? haversineM(latest, appointment.destination) : null,
      isTracking: reason === null,
      stoppedReason: reason,
    };
  },
};
