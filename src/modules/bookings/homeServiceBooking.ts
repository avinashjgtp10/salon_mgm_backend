// Rules for a Home Service booked from the public booking page.

export interface HomeServiceConfig {
    /** Settings > Extras. */
    enabled: boolean;
    /** The owner's minimum notice for online Home Service bookings; 0 when not set. */
    noticeMinutes: number;
    /** Added once to each home visit; absent when the owner hasn't set one. */
    travelCharge?: number;
}

export const DEFAULT_TRAVEL_MINUTES = 30;
export const MIN_ADDRESS_LENGTH = 10;
export const MAX_ADDRESS_LENGTH = 500;

/** Reads the salon_settings 'home_service' value, stored as JSON text or an object. Off when unreadable. */
export function parseHomeServiceConfig(raw: unknown): HomeServiceConfig {
    let value: any = raw;
    if (typeof raw === "string") {
        try { value = JSON.parse(raw); } catch { value = null; }
    }
    const hours = Number(value?.online_notice_hours);
    const charge = Math.round(Number(value?.travel_charge) * 100) / 100;
    return {
        enabled: value?.enabled === true,
        noticeMinutes: Number.isFinite(hours) && hours > 0 ? Math.round(hours * 60) : 0,
        ...(Number.isFinite(charge) && charge > 0 ? { travelCharge: charge } : {}),
    };
}

/** True when the service can be booked as a Home Service. */
export const isHomeBookable = (service: { home_service_enabled?: boolean | null; home_service_price?: unknown }) =>
    service.home_service_enabled === true && Number(service.home_service_price) > 0;

/**
 * How far ahead a Home Service must be booked: the owner's notice, and never less
 * than the travel time, because staff can't have left in the past.
 */
export const homeLeadMinutes = (config: HomeServiceConfig, travelMinutes: number) =>
    Math.max(config.noticeMinutes, travelMinutes);

type LocalMoment = { dateStr: string; minutes: number };

/** Is `slot` at or after `earliest`? Both are salon-local. */
export const isAtOrAfter = (slot: LocalMoment, earliest: LocalMoment) =>
    slot.dateStr > earliest.dateStr || (slot.dateStr === earliest.dateStr && slot.minutes >= earliest.minutes);

/** The minutes a staff member must be clear of other work: the visit plus the trip each way, within the day. */
export const travelWindow = (start: number, durationMinutes: number, travelMinutes: number) => ({
    start: Math.max(0, start - travelMinutes),
    end: Math.min(24 * 60, start + durationMinutes + travelMinutes),
});
