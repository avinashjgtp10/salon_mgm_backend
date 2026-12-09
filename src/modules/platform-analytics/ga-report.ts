import axios from "axios";
import jwt from "jsonwebtoken";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { decryptSecret, encryptSecret, secretBoxConfigured } from "../ai-credentials/secret-box";

// Google Analytics Data API, read with ONE service account for the whole platform (saved by Super Admin).
// A salon's report is always limited to its own booking page path, so entering someone else's Property ID shows
// nothing of theirs.

const MISSING = new Set(["42P01", "42703"]);
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CACHE_TTL_MS = 15 * 60_000;
export const PROPERTY_ID_RE = /^\d{5,15}$/;

const notMigrated = () => new AppError(503, "Google Analytics reports aren't available on this environment yet. Ask your admin to apply the pending update.", "FEATURE_UNAVAILABLE");
const bad = (message: string) => new AppError(400, message, "VALIDATION_ERROR");

export function cleanPropertyId(raw: unknown): string | null {
    if (raw !== null && typeof raw !== "string") throw bad("ga_property_id must be text");
    const id = (raw ?? "").trim();
    if (id && !PROPERTY_ID_RE.test(id)) throw bad("The Property ID is a number. It is not the G- Measurement ID.");
    return id || null;
}

export interface GaReport {
    days: number;
    visitors: number;
    page_views: number;
    events: Record<string, number>;
    daily: { date: string; visitors: number }[];
    sources: { source: string; visitors: number }[];
}

export interface GaReportResponse {
    service_email: string | null;
    property_id: string | null;
    report: GaReport | null;
}

async function platformRow(): Promise<{ ga_property_id: string | null; ga_service_email: string | null; ga_service_key_enc: string | null } | null> {
    try {
        const { rows } = await pool.query(`SELECT ga_property_id, ga_service_email, ga_service_key_enc FROM platform_analytics_settings WHERE id = TRUE`);
        return rows[0] ?? null;
    } catch (err: any) {
        if (MISSING.has(err?.code)) return null;
        throw err;
    }
}

let token: { value: string; expiresAt: number; email: string } | null = null;
const cache = new Map<string, { report: GaReport; expiresAt: number }>();
export interface GaRealtime { ready: boolean; active_users: number; pages: { page: string; users: number }[] }
const realtimeCache = new Map<string, { data: GaRealtime; expiresAt: number }>();

async function accessToken(email: string, keyEnc: string, forSalon: boolean): Promise<string> {
    if (token && token.email === email && token.expiresAt > Date.now()) return token.value;
    try {
        const assertion = jwt.sign(
            { scope: "https://www.googleapis.com/auth/analytics.readonly" },
            decryptSecret(keyEnc),
            { algorithm: "RS256", issuer: email, audience: TOKEN_URL, expiresIn: "1h" },
        );
        const { data } = await axios.post(
            TOKEN_URL,
            new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
            { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 10_000 },
        );
        token = { value: data.access_token, email, expiresAt: Date.now() + 50 * 60_000 };
        return token.value;
    } catch {
        throw new AppError(424, forSalon
            ? "Reports are not available right now. Please contact SalonOx support."
            : "Google did not accept the service account key. Save the key again.", "UPSTREAM_ERROR");
    }
}

async function fetchReport(propertyId: string, bearer: string, email: string, days: number, path: string | null): Promise<GaReport> {
    const base = {
        dateRanges: [{ startDate: `${days - 1}daysAgo`, endDate: "today" }],
        ...(path ? { dimensionFilter: { filter: { fieldName: "pagePath", stringFilter: { matchType: "EXACT", value: path } } } } : {}),
    };
    const requests = [
        { ...base, metrics: [{ name: "activeUsers" }, { name: "screenPageViews" }] },
        { ...base, dimensions: [{ name: "eventName" }], metrics: [{ name: "eventCount" }], limit: 100 },
        { ...base, dimensions: [{ name: "date" }], metrics: [{ name: "activeUsers" }], orderBys: [{ dimension: { dimensionName: "date" } }], limit: 100 },
        { ...base, dimensions: [{ name: "sessionSource" }], metrics: [{ name: "activeUsers" }], orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }], limit: 8 },
    ];
    let reports: any[];
    try {
        const { data } = await axios.post(
            `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:batchRunReports`,
            { requests },
            { headers: { Authorization: `Bearer ${bearer}` }, timeout: 15_000 },
        );
        reports = data.reports ?? [];
    } catch (err: any) {
        const status = err?.response?.status;
        const reason = String(err?.response?.data?.error?.message ?? "").slice(0, 400);
        if (status === 403) throw new AppError(424, path
            ? `Google refused access. Add ${email} as a Viewer on this property.`
            : `Google refused access. Add ${email} as a Viewer on this property, and check that the Analytics Data API is enabled.${reason ? ` Google says: ${reason}` : ""}`, "UPSTREAM_ERROR");
        if (status === 400 || status === 404) throw new AppError(424, "Google could not find that property. Check the Property ID.", "UPSTREAM_ERROR");
        if (status === 429) throw new AppError(424, "Google's report limit is reached for now. Try again later.", "UPSTREAM_ERROR");
        throw new AppError(424, "Could not reach Google Analytics. Try again.", "UPSTREAM_ERROR");
    }
    const rows = (i: number): { key: string; values: number[] }[] =>
        (reports[i]?.rows ?? []).map((r: any) => ({
            key: r.dimensionValues?.[0]?.value ?? "",
            values: (r.metricValues ?? []).map((m: any) => Number(m.value) || 0),
        }));
    // Google leaves out days with no visitors.
    const byDate = new Map(rows(2).map((r) => [r.key, r.values[0]]));
    const total = rows(0)[0]?.values ?? [0, 0];
    const timeZone: string = reports[2]?.metadata?.timeZone || "UTC";
    const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const daily = Array.from({ length: days }, (_, i) => {
        const date = dayKey.format(new Date(Date.now() - (days - 1 - i) * 86_400_000));
        return { date, visitors: byDate.get(date.replace(/-/g, "")) ?? 0 };
    });
    return {
        days,
        visitors: total[0],
        page_views: total[1],
        events: Object.fromEntries(rows(1).map((r) => [r.key, r.values[0]])),
        daily,
        sources: rows(3).map((r) => ({ source: r.key, visitors: r.values[0] })),
    };
}

const cleanDays = (raw: unknown): number => ([7, 28, 90].includes(Number(raw)) ? Number(raw) : 28);

async function build(propertyId: string | null, path: string | null, rawDays: unknown): Promise<GaReportResponse> {
    const row = await platformRow();
    const email = row?.ga_service_key_enc ? row.ga_service_email : null;
    if (!email || !propertyId) return { service_email: email, property_id: propertyId, report: null };
    const days = cleanDays(rawDays);
    const key = `${email}|${propertyId}|${path}|${days}`;
    let hit = cache.get(key);
    if (!hit || hit.expiresAt < Date.now()) {
        const report = await fetchReport(propertyId, await accessToken(email, row!.ga_service_key_enc!, path !== null), email, days, path);
        if (cache.size > 500) cache.clear();
        hit = { report, expiresAt: Date.now() + CACHE_TTL_MS };
        cache.set(key, hit);
    }
    return { service_email: email, property_id: propertyId, report: hit.report };
}

async function salonRow(salonId: string): Promise<{ slug: string | null; ga_property_id: string | null } | undefined> {
    try {
        return (await pool.query(
            `SELECT s.slug, m.ga_property_id FROM salons s LEFT JOIN marketplace_profiles m ON m.salon_id = s.id WHERE s.id = $1`,
            [salonId],
        )).rows[0];
    } catch (err: any) {
        if (MISSING.has(err?.code)) throw notMigrated();
        throw err;
    }
}

async function realtime(propertyId: string | null, title: string | null): Promise<GaRealtime> {
    const row = await platformRow();
    const email = row?.ga_service_key_enc ? row.ga_service_email : null;
    if (!email || !propertyId) return { ready: false, active_users: 0, pages: [] };
    const key = `${email}|${propertyId}|${title}`;
    const hit = realtimeCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.data;
    const bearer = await accessToken(email, row!.ga_service_key_enc!, title !== null);
    const filter = title ? { dimensionFilter: { filter: { fieldName: "unifiedScreenName", stringFilter: { matchType: "EXACT", value: title } } } } : {};
    const run = async (body: object): Promise<any[]> => {
        try {
            const { data } = await axios.post(
                `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runRealtimeReport`,
                { ...filter, ...body },
                { headers: { Authorization: `Bearer ${bearer}` }, timeout: 10_000 },
            );
            return data.rows ?? [];
        } catch (err: any) {
            const reason = String(err?.response?.data?.error?.message ?? "").slice(0, 400);
            throw new AppError(424, `Could not read live numbers from Google Analytics.${reason && !title ? ` Google says: ${reason}` : ""}`, "UPSTREAM_ERROR");
        }
    };
    // The total is asked for on its own: one person on two pages would be counted twice by adding the pages up.
    const [total, pages] = await Promise.all([
        run({ metrics: [{ name: "activeUsers" }] }),
        title ? Promise.resolve([] as any[])
            : run({ dimensions: [{ name: "unifiedScreenName" }], metrics: [{ name: "activeUsers" }], orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }], limit: 8 }),
    ]);
    const data: GaRealtime = {
        ready: true,
        active_users: Number(total[0]?.metricValues?.[0]?.value) || 0,
        pages: pages.map((r: any) => ({ page: r.dimensionValues?.[0]?.value ?? "", users: Number(r.metricValues?.[0]?.value) || 0 })),
    };
    // Shared by everyone looking, so Google's realtime limit isn't used up.
    if (realtimeCache.size > 500) realtimeCache.clear();
    realtimeCache.set(key, { data, expiresAt: Date.now() + 25_000 });
    return data;
}

export const gaReports = {
    async salonConnection(salonId: string): Promise<GaReportResponse> {
        const [salon, platform] = [await salonRow(salonId), await platformRow()];
        return {
            service_email: platform?.ga_service_key_enc ? platform.ga_service_email : null,
            property_id: salon?.ga_property_id ?? null,
            report: null,
        };
    },

    async forSalon(salonId: string, days: unknown): Promise<GaReportResponse> {
        const row = await salonRow(salonId);
        // Without its own address there is nothing to limit the report to, so none is read.
        if (!row?.slug) return build(null, null, days);
        return build(row.ga_property_id ?? null, `/book/${row.slug}`, days);
    },

    async forPlatform(days: unknown): Promise<GaReportResponse> {
        return build((await platformRow())?.ga_property_id ?? null, null, days);
    },

    async setSalonProperty(salonId: string, raw: unknown) {
        const id = cleanPropertyId(raw);
        try {
            const { rowCount } = await pool.query(`UPDATE marketplace_profiles SET ga_property_id = $1, updated_at = NOW() WHERE salon_id = $2`, [id, salonId]);
            if (!rowCount) throw new AppError(404, "Save your Online Booking Page first.", "NOT_FOUND");
        } catch (err: any) {
            if (MISSING.has(err?.code)) throw notMigrated();
            throw err;
        }
        return { ga_property_id: id };
    },

    /** SalonOx's own users in the last 30 minutes (Google's Realtime API). */
    async platformRealtime(): Promise<GaRealtime> {
        return realtime((await platformRow())?.ga_property_id ?? null, null);
    },

    /** Users on this salon's own booking page in the last 30 minutes. */
    async salonRealtime(salonId: string): Promise<GaRealtime> {
        const salon = await salonRow(salonId);
        if (!salon?.slug) return realtime(null, null);
        // The booking page reports its address as the page title, which is what Realtime can filter on.
        return realtime(salon.ga_property_id ?? null, `/book/${salon.slug}`);
    },

    async platformSettings() {
        const row = await platformRow();
        return { ga_property_id: row?.ga_property_id ?? null, service_email: row?.ga_service_key_enc ? row.ga_service_email : null };
    },

    /** An empty key keeps the saved one. `remove_key` deletes it. */
    async setPlatformSettings(body: Record<string, unknown>, userId: string | null) {
        const propertyId = cleanPropertyId(body.ga_property_id ?? null);
        const rawKey = String(body.service_account_json ?? "").trim();
        let email: string | null = null;
        let keyEnc: string | null = null;
        if (rawKey) {
            if (!secretBoxConfigured()) throw new AppError(503, "The server has no encryption key, so the key can't be stored safely.", "FEATURE_UNAVAILABLE");
            let parsed: any;
            try { parsed = JSON.parse(rawKey); } catch { throw bad("Paste the whole JSON key file from Google Cloud."); }
            if (typeof parsed?.client_email !== "string" || typeof parsed?.private_key !== "string" || !parsed.private_key.includes("PRIVATE KEY"))
                throw bad("That file is not a service account key: client_email and private_key are needed.");
            email = parsed.client_email;
            keyEnc = encryptSecret(parsed.private_key);
        }
        const remove = body.remove_key === true;
        try {
            await pool.query(
                `INSERT INTO platform_analytics_settings (id, ga_property_id, ga_service_email, ga_service_key_enc, updated_by, updated_at)
                 VALUES (TRUE, $1, $2, $3, $4, NOW())
                 ON CONFLICT (id) DO UPDATE SET
                   ga_property_id     = $1,
                   ga_service_email   = CASE WHEN $5 THEN NULL ELSE COALESCE($2, platform_analytics_settings.ga_service_email) END,
                   ga_service_key_enc = CASE WHEN $5 THEN NULL ELSE COALESCE($3, platform_analytics_settings.ga_service_key_enc) END,
                   updated_by = $4, updated_at = NOW()`,
                [propertyId, email, keyEnc, userId, remove],
            );
        } catch (err: any) {
            if (MISSING.has(err?.code)) throw notMigrated();
            throw err;
        }
        token = null;
        realtimeCache.clear();
        cache.clear();
        return this.platformSettings();
    },
};
