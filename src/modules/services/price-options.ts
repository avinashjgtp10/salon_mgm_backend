import { AppError } from "../../middleware/error.middleware";

/**
 * A service can be sold in several lengths, each with its own price ("1 hr 5, 2 hr 10").
 * They live in services.price_options (JSONB). An empty list is an ordinary service with one price and one length.
 * With options, the SHORTEST one is also copied into price / duration_minutes / home_service_price, so everything
 * that reads those columns (lists, reports, packages, menus) keeps working unchanged.
 */
export type PriceOption = {
    /** Minutes. Unique within a service. */
    duration: number;
    price: number;
    /** Price for a home visit. Required on every option of a service offered at home, otherwise null. */
    home_price?: number | null;
};

export const MIN_PRICE_OPTIONS = 2;
export const MAX_PRICE_OPTIONS = 12;

const invalid = (message: string) => new AppError(400, message, "VALIDATION_ERROR");
const isPositive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Request check: leaving the field out, or sending [], is always fine. */
export function validatePriceOptions(value: unknown): void {
    if (value === undefined) return;
    if (!Array.isArray(value)) throw invalid("price_options must be an array");
    if (value.length === 0) return;
    if (value.length < MIN_PRICE_OPTIONS || value.length > MAX_PRICE_OPTIONS) {
        throw invalid(`price_options needs between ${MIN_PRICE_OPTIONS} and ${MAX_PRICE_OPTIONS} entries`);
    }
    const seen = new Set<number>();
    for (const option of value as any[]) {
        if (!option || typeof option !== "object") throw invalid("Each price option must be an object");
        if (!Number.isInteger(option.duration) || option.duration <= 0 || option.duration > 24 * 60) {
            throw invalid("Each price option needs a duration between 1 and 1440 minutes");
        }
        if (seen.has(option.duration)) throw invalid("Two price options have the same duration");
        seen.add(option.duration);
        if (!isPositive(option.price)) throw invalid("Each price option needs a price above 0");
        if (option.home_price !== undefined && option.home_price !== null && !isPositive(option.home_price)) {
            throw invalid("A home visit price must be above 0");
        }
    }
}

/** The stored list as numbers, shortest first. Anything else reads as "no options". */
export function readPriceOptions(value: unknown): PriceOption[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((o: any) => ({
            duration: Number(o?.duration),
            price: Number(o?.price),
            home_price: Number(o?.home_price) > 0 ? Number(o.home_price) : null,
        }))
        .filter((o) => o.duration > 0 && o.price > 0)
        .sort((a, b) => a.duration - b.duration);
}

/**
 * What to save when a request carries options: the list cleaned and sorted, and the single price, length and home
 * price taken from the shortest one. A request without options is returned as it is.
 */
export function withBaseFromOptions<T extends { price_options?: unknown; price?: unknown; duration?: unknown; home_service_price?: unknown }>(
    body: T,
    homeEnabled: boolean,
): T {
    if (body.price_options === undefined) return body;
    const options = readPriceOptions(body.price_options)
        .map((o) => ({ ...o, home_price: homeEnabled ? o.home_price : null }));
    if (options.length === 0) return { ...body, price_options: [] };
    if (homeEnabled && options.some((o) => !o.home_price)) {
        throw invalid("Every price option needs a home visit price when Home Service is on");
    }
    const first = options[0]!;
    return {
        ...body,
        price_options: options,
        price: first.price,
        duration: first.duration,
        ...(homeEnabled ? { home_service_price: first.home_price } : {}),
    };
}

/**
 * The service as it is sold at the chosen length: that price, length and home price. No choice means the shortest.
 * A length that is no longer offered is refused rather than quietly booked as another one.
 */
export function applyPriceOption<T extends { price_options?: unknown; duration?: unknown }>(service: T, duration?: number | null): T {
    const options = readPriceOptions(service.price_options);
    const gone = () => new AppError(409, "That duration is no longer offered for this service. Please choose again.", "OPTION_UNAVAILABLE");
    if (options.length === 0) {
        if (duration != null && Number(duration) !== Number(service.duration)) throw gone();
        return service;
    }
    const option = duration == null ? options[0] : options.find((o) => o.duration === Number(duration));
    if (!option) throw gone();
    return { ...service, duration: option.duration, price: option.price, home_service_price: option.home_price ?? null };
}
