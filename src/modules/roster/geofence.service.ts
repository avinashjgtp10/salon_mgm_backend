import type { PoolClient } from "pg";
import logger from "../../config/logger";
import { geofenceFlag } from "./geofence.logic";

type Position = { latitude: number | null; longitude: number | null };

/**
 * Saves the geofence flag on today's attendance row (QA P3-12 to P3-14). Runs inside the check-in transaction, but under a savepoint, so
 * a missing column (Phase 3 SQL not run yet) or any other problem can never make a check-in fail: a flag is information only.
 */
export async function applyGeofenceFlag(client: PoolClient, salonId: string, staffId: string, date: string, position: Position | null | undefined) {
    await client.query("SAVEPOINT geofence");
    try {
        const { rows } = await client.query(
            `SELECT b.latitude::float AS latitude, b.longitude::float AS longitude, COALESCE(b.geofence_radius_m, 150) AS radius_m
             FROM staff s LEFT JOIN branches b ON b.id = s.branch_id WHERE s.id = $1 AND s.salon_id = $2`, [staffId, salonId]);
        const branch = rows[0] ? { latitude: rows[0].latitude, longitude: rows[0].longitude, radius_m: Number(rows[0].radius_m) } : null;
        const { flag, distance_m } = geofenceFlag(position, branch);
        await client.query(
            `UPDATE attendance SET location_flag = $4, location_distance_m = $5, location_flag_reviewed_at = NULL WHERE salon_id = $1 AND staff_id = $2 AND date = $3::date`,
            [salonId, staffId, date, flag, distance_m]);
        await client.query("RELEASE SAVEPOINT geofence");
    } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT geofence").catch(() => undefined);
        logger.warn("geofence flag skipped", { error });
    }
}
