// Geofence maths (QA plan P3-12 to P3-14). A flag is information for the owner: it never blocks a check-in.

export type GeoFlag = "outside_branch" | "location_unavailable" | null;

/** Distance in metres between two coordinates (haversine). */
export function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6_371_000;
    const rad = (d: number) => (d * Math.PI) / 180;
    const dLat = rad(lat2 - lat1);
    const dLon = rad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
    return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
}

/**
 * - No coordinates sent (phone location off)              -> "location_unavailable"
 * - Branch has no coordinates saved                       -> no flag (nothing to compare against)
 * - Farther than the radius from the branch               -> "outside_branch"
 */
export function geofenceFlag(
    point: { latitude: number | null; longitude: number | null } | null | undefined,
    branch: { latitude: number | null; longitude: number | null; radius_m: number } | null | undefined,
): { flag: GeoFlag; distance_m: number | null } {
    const has = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
    if (!point || !has(point.latitude) || !has(point.longitude)) return { flag: "location_unavailable", distance_m: null };
    if (!branch || !has(branch.latitude) || !has(branch.longitude)) return { flag: null, distance_m: null };
    const d = distanceMeters(point.latitude, point.longitude, branch.latitude, branch.longitude);
    return { flag: d > branch.radius_m ? "outside_branch" : null, distance_m: d };
}
