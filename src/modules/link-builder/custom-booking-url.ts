// A salon's own booking link (Online Booking > Marketplace profile), used instead of the SalonOx one
// wherever a booking link is shown or sent. The salon's page must embed or redirect to the SalonOx
// booking page; the query parameters added here are passed through by its embed script.
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

export const CUSTOM_BOOKING_URL_MAX = 300;

const invalid = (message: string) => new AppError(400, message, "VALIDATION_ERROR");

const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** Our own hosts: saving one of these as a "custom" link could redirect the digital menu in a circle. */
function ownHosts(): string[] {
    const hosts = ["salonox.com"];
    for (const base of [process.env.APP_BASE_URL, process.env.FRONTEND_URL]) {
        try { if (base) hosts.push(bare(new URL(base).hostname)); } catch { /* not a URL */ }
    }
    return hosts;
}

/** undefined/null/blank -> null (= use the SalonOx link); else the validated https URL. */
export function normalizeCustomBookingUrl(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") throw invalid("Booking link must be text");
    const text = raw.trim();
    if (!text) return null;
    let url: URL;
    try { url = new URL(text); } catch { throw invalid("Enter a full link, like https://yoursalon.com/booking"); }
    if (url.protocol !== "https:") throw invalid("Your booking link must start with https://");
    if (url.username || url.password || !url.hostname.includes(".")) throw invalid("Enter a valid website link");
    if (url.hash) throw invalid("Your booking link can't contain #");
    if (ownHosts().includes(bare(url.hostname))) throw invalid("Enter your own website link, not a SalonOx link");
    if (url.href.length > CUSTOM_BOOKING_URL_MAX) {
        throw invalid(`Booking link must be ${CUSTOM_BOOKING_URL_MAX} characters or fewer`);
    }
    return url.href;
}

/** The salon's own link with the booking details added; keeps any query the link already has. */
export function withBookingParams(base: string, params: Record<string, string>): string {
    const url = new URL(base);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.href;
}

export async function findCustomBookingUrl(salonId: string): Promise<string | null> {
    try {
        const { rows } = await pool.query(
            `SELECT custom_booking_url FROM marketplace_profiles WHERE salon_id = $1`,
            [salonId]
        );
        return rows[0]?.custom_booking_url || null;
    } catch (err: any) {
        // Migration/add_marketplace_custom_booking_url.sql not run on this database.
        if (err?.code === "42703") return null;
        throw err;
    }
}
