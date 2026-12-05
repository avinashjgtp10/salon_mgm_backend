// The map pin a client confirms when booking a Home Service online.

export const LOCATION_TEXT_LIMITS = {
    apartment_number: 60,
    building_name: 120,
    street: 160,
    area: 120,
    city: 100,
    state: 100,
    postal_code: 20,
    country: 100,
    landmark: 160,
    additional_instructions: 500,
} as const;

export type LocationDetails = Partial<Record<keyof typeof LOCATION_TEXT_LIMITS, string>>;

export interface HomeLocation {
    latitude: number;
    longitude: number;
    confirmed: true;
    details: LocationDetails;
}

const inRange = (value: unknown, limit: number): value is number =>
    typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;

/** Checks an untrusted `home_location`. Returns the cleaned pin, or what is wrong with it. */
export function readHomeLocation(raw: unknown): { location: HomeLocation } | { error: string } {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { error: "Please choose your location on the map and confirm it" };
    }
    const value = raw as Record<string, unknown>;
    if (!inRange(value.latitude, 90) || !inRange(value.longitude, 180)) {
        return { error: "The map location is invalid. Please choose it again" };
    }
    if (value.confirmed !== true) return { error: "Please confirm your location on the map" };

    const source = (value.details && typeof value.details === "object" ? value.details : {}) as Record<string, unknown>;
    const details: LocationDetails = {};
    for (const [key, max] of Object.entries(LOCATION_TEXT_LIMITS) as [keyof typeof LOCATION_TEXT_LIMITS, number][]) {
        const text = source[key];
        if (text === undefined || text === null || text === "") continue;
        if (typeof text !== "string") return { error: `${key.replace(/_/g, " ")} must be text` };
        if (text.trim().length > max) return { error: `${key.replace(/_/g, " ")} must be ${max} characters or fewer` };
        if (text.trim()) details[key] = text.trim();
    }
    return { location: { latitude: value.latitude, longitude: value.longitude, confirmed: true, details } };
}
