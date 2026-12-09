import pool from "../../config/database";

/**
 * How far a punch happened from the salon.
 *
 * Attendance asks one question - was this person at work? - and a distance is
 * the only honest answer to it. A reverse-geocoded street address cannot be
 * checked against anything, and a nearby-business name is a guess: phone GPS
 * is good to tens of metres, so in a row of shops the nearest business is
 * regularly the wrong one. A measured distance carries its own uncertainty
 * with it and lets the person reading it decide.
 */

/** Mean Earth radius in metres (IUGG). */
const EARTH_RADIUS_M = 6_371_008.8;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/**
 * node-postgres returns NUMERIC as a string to avoid losing precision, so
 * coordinates arrive as text. Anything that is not a finite number - null, an
 * empty column, a malformed row - becomes null rather than NaN or 0, because a
 * missing coordinate is not a coordinate of zero.
 */
export const toCoordinate = (value: unknown): number | null => {
    if (value === null || value === undefined || value === "") return null;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
};

export type Position = { latitude: number | null; longitude: number | null };

/**
 * Great-circle distance in whole metres, or null when either position is
 * incomplete. Rounded because sub-metre precision would imply an accuracy the
 * underlying GPS fix does not have.
 */
export const distanceInMetres = (from: Position, to: Position): number | null => {
    if (from.latitude === null || from.longitude === null) return null;
    if (to.latitude === null || to.longitude === null) return null;

    const deltaLatitude = toRadians(to.latitude - from.latitude);
    const deltaLongitude = toRadians(to.longitude - from.longitude);
    const halfChord =
        Math.sin(deltaLatitude / 2) ** 2 +
        Math.cos(toRadians(from.latitude)) * Math.cos(toRadians(to.latitude)) *
        Math.sin(deltaLongitude / 2) ** 2;

    return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(halfChord))));
};

/**
 * The salon's own position, or nulls when the owner never picked a place on the
 * map. Every distance is null in that case, which is correct: without knowing
 * where the salon is, nothing can be said about how far away a punch was.
 */
export const getSalonPosition = async (salonId: string): Promise<Position> => {
    const { rows } = await pool.query<{ latitude: unknown; longitude: unknown }>(
        "SELECT latitude, longitude FROM salons WHERE id = $1",
        [salonId],
    );

    return {
        latitude: toCoordinate(rows[0]?.latitude),
        longitude: toCoordinate(rows[0]?.longitude),
    };
};
