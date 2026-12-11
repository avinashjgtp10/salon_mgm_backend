import pool from "../../config/database";
import type { LocationPing, StoredPing } from "./home-service-tracking.types";

/**
 * The booking a ping is about, reduced to what the rules need: whose salon it
 * is, whether it is a Home Service at all, whether it is still running, and
 * who is allowed to send for it.
 */
export type TrackedAppointment = {
  id: string;
  salonId: string;
  status: string;
  isHomeService: boolean;
  /** staff.id on the booking itself. */
  staffId: string | null;
  /** staff.id values taken from the services JSON, including co-staff. */
  serviceStaffIds: string[];
  staffName: string | null;
  destination: { latitude: number; longitude: number } | null;
};

const num = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const toStored = (row: any): StoredPing => ({
  latitude: Number(row.latitude),
  longitude: Number(row.longitude),
  accuracyM: num(row.accuracy_m),
  headingDeg: num(row.heading_deg),
  speedMps: num(row.speed_mps),
  recordedAt: new Date(row.recorded_at).toISOString(),
});

export const homeServiceTrackingRepository = {
  /**
   * Reads the booking plus every staff id attached to it.
   *
   * The services JSON carries `staff_id` per row and an optional
   * `co_staff_ids` array, which is how appointments.repository.ts's
   * assigned_staff_id filter decides the same question — a visit done by a
   * second staff member must not be refused here while the calendar counts
   * them as assigned.
   */
  async findAppointment(appointmentId: string): Promise<TrackedAppointment | null> {
    const { rows } = await pool.query(
      `SELECT a.id,
              a.salon_id,
              a.status,
              COALESCE(a.is_home_service, FALSE)        AS is_home_service,
              a.staff_id,
              a.home_service_latitude,
              a.home_service_longitude,
              a.home_service_location_confirmed_at,
              NULLIF(TRIM(CONCAT_WS(' ', st.first_name, st.last_name)), '') AS staff_name,
              COALESCE((
                SELECT ARRAY_AGG(DISTINCT sid)
                  FROM jsonb_array_elements(COALESCE(a.services::jsonb, '[]'::jsonb)) service,
                       LATERAL (
                         SELECT service->>'staff_id' AS sid
                         UNION ALL
                         SELECT jsonb_array_elements_text(COALESCE(service->'co_staff_ids', '[]'::jsonb))
                       ) ids
                 WHERE sid IS NOT NULL AND sid <> ''
              ), ARRAY[]::text[]) AS service_staff_ids
         FROM appointments a
         LEFT JOIN staff st ON st.id = a.staff_id
        WHERE a.id = $1`,
      [appointmentId],
    );

    const row = rows[0];
    if (!row) return null;

    const latitude = num(row.home_service_latitude);
    const longitude = num(row.home_service_longitude);

    return {
      id: String(row.id),
      salonId: String(row.salon_id),
      status: String(row.status ?? ""),
      isHomeService: row.is_home_service === true,
      staffId: row.staff_id ? String(row.staff_id) : null,
      serviceStaffIds: (row.service_staff_ids ?? []).map(String),
      staffName: row.staff_name ?? null,
      // Only a confirmed pin is a destination — the same rule the booking
      // screens use, so an unconfirmed guess never drives a distance readout.
      destination:
        latitude !== null && longitude !== null && row.home_service_location_confirmed_at
          ? { latitude, longitude }
          : null,
    };
  },

  /** The staff row for a user account, or null when the account has none. */
  async findStaffIdForUser(userId: string, salonId: string): Promise<string | null> {
    const { rows } = await pool.query(
      `SELECT id FROM staff WHERE user_id = $1 AND salon_id = $2 LIMIT 1`,
      [userId, salonId],
    );
    return rows[0]?.id ? String(rows[0].id) : null;
  },

  async insertPing(
    appointmentId: string,
    salonId: string,
    staffUserId: string,
    ping: LocationPing,
  ): Promise<StoredPing> {
    const { rows } = await pool.query(
      `INSERT INTO home_service_staff_locations
         (appointment_id, salon_id, staff_user_id, latitude, longitude,
          accuracy_m, heading_deg, speed_mps, recorded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, NOW()))
       RETURNING latitude, longitude, accuracy_m, heading_deg, speed_mps, recorded_at`,
      [
        appointmentId,
        salonId,
        staffUserId,
        ping.latitude,
        ping.longitude,
        ping.accuracyM ?? null,
        ping.headingDeg ?? null,
        ping.speedMps ?? null,
        ping.recordedAt ?? null,
      ],
    );
    return toStored(rows[0]);
  },

  /**
   * The trail, oldest first, newest `limit` points.
   *
   * Ordered newest-first in SQL so the index is used and the cap keeps the
   * newest points, then reversed for drawing.
   */
  async findTrail(appointmentId: string, limit: number): Promise<StoredPing[]> {
    const { rows } = await pool.query(
      `SELECT latitude, longitude, accuracy_m, heading_deg, speed_mps, recorded_at
         FROM home_service_staff_locations
        WHERE appointment_id = $1
        ORDER BY recorded_at DESC
        LIMIT $2`,
      [appointmentId, limit],
    );
    return rows.map(toStored).reverse();
  },

  /** The user account that last sent for this booking. */
  async findLastStaffUserId(appointmentId: string): Promise<string | null> {
    const { rows } = await pool.query(
      `SELECT staff_user_id
         FROM home_service_staff_locations
        WHERE appointment_id = $1
        ORDER BY recorded_at DESC
        LIMIT 1`,
      [appointmentId],
    );
    return rows[0]?.staff_user_id ? String(rows[0].staff_user_id) : null;
  },
};
