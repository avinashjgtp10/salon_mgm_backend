// ============================================================
// SalonOx — Public booking page counts
// ============================================================
//
// One row per visit, so a repeated request can never count a visit or a step twice. Each step keeps the time it was
// first reached, and reaching a later step also fills the earlier ones: a lost request can't make "booked" larger than
// "visits".

import pool from "../../config/database";

export type VisitStep = "visit" | "services" | "confirm";

export interface VisitCounts {
    visits: number;
    saw_services: number;
    reached_confirm: number;
    booked: number;
    /** Booked visits whose client came: the appointment has been billed (paid or part paid). */
    completed: number;
}

export interface VisitStats {
    all: VisitCounts;
    meta_ads: VisitCounts;
    /** The salon-local date of the first visit ever counted, or null when there is none. */
    counting_since: string | null;
}

const UNDEFINED_TABLE = "42P01";
const FOREIGN_KEY_VIOLATION = "23503";

// Counting must never be an error for a customer: no table yet, or a salon_id that isn't a salon, is simply not counted.
async function ignoreUncountable(write: Promise<unknown>): Promise<void> {
    try {
        await write;
    } catch (err: any) {
        if (err?.code !== UNDEFINED_TABLE && err?.code !== FOREIGN_KEY_VIOLATION) throw err;
    }
}

const noCounts = (): VisitCounts => ({ visits: 0, saw_services: 0, reached_confirm: 0, booked: 0, completed: 0 });

export const bookingVisitsRepository = {
    record(salonId: string, visitId: string, step: VisitStep, fromMetaAd: boolean): Promise<void> {
        const confirmed = step === "confirm";
        const sawServices = confirmed || step === "services";
        return ignoreUncountable(pool.query(
            `INSERT INTO booking_page_visits AS v (salon_id, visit_id, services_at, confirm_at, from_meta_ad)
             VALUES ($1, $2,
                     CASE WHEN $3::boolean THEN NOW() END,
                     CASE WHEN $4::boolean THEN NOW() END,
                     $5)
             ON CONFLICT (salon_id, visit_id) DO UPDATE SET
                 services_at  = COALESCE(v.services_at, EXCLUDED.services_at),
                 confirm_at   = COALESCE(v.confirm_at, EXCLUDED.confirm_at),
                 from_meta_ad = v.from_meta_ad OR EXCLUDED.from_meta_ad`,
            [salonId, visitId, sawServices, confirmed, fromMetaAd]
        ));
    },

    /** Called by the server only, after the appointment is saved. */
    markBooked(salonId: string, visitId: string, appointmentId: string): Promise<void> {
        return ignoreUncountable(pool.query(
            `INSERT INTO booking_page_visits AS v (salon_id, visit_id, services_at, confirm_at, booked_at, appointment_id)
             VALUES ($1, $2, NOW(), NOW(), NOW(), $3)
             ON CONFLICT (salon_id, visit_id) DO UPDATE SET
                 services_at    = COALESCE(v.services_at, EXCLUDED.services_at),
                 confirm_at     = COALESCE(v.confirm_at, EXCLUDED.confirm_at),
                 booked_at      = COALESCE(v.booked_at, EXCLUDED.booked_at),
                 appointment_id = COALESCE(v.appointment_id, EXCLUDED.appointment_id)`,
            [salonId, visitId, appointmentId]
        ));
    },

    /** Visits that STARTED between the two salon-local dates, both included. A null date leaves that end open. */
    async stats(salonId: string, from: string | null, to: string | null, timeZone: string): Promise<VisitStats> {
        const [counted, first] = await Promise.all([
            pool.query(
                `SELECT from_meta_ad,
                        COUNT(*)::int            AS visits,
                        COUNT(services_at)::int  AS saw_services,
                        COUNT(confirm_at)::int   AS reached_confirm,
                        COUNT(booked_at)::int    AS booked,
                        COUNT(*) FILTER (WHERE booked_at IS NOT NULL AND EXISTS (
                            SELECT 1 FROM appointments a
                             WHERE a.id = v.appointment_id AND a.salon_id = v.salon_id AND a.status IN ('paid', 'partial')
                        ))::int AS completed
                   FROM booking_page_visits v
                  WHERE salon_id = $1
                    AND ($2::date IS NULL OR first_seen_at >= ($2::date::timestamp AT TIME ZONE $4::text))
                    AND ($3::date IS NULL OR first_seen_at <  (($3::date + 1)::timestamp AT TIME ZONE $4::text))
                  GROUP BY from_meta_ad`,
                [salonId, from, to, timeZone]
            ),
            pool.query(
                `SELECT to_char(MIN(first_seen_at) AT TIME ZONE $2::text, 'YYYY-MM-DD') AS since
                   FROM booking_page_visits WHERE salon_id = $1`,
                [salonId, timeZone]
            ),
        ]);

        const all = noCounts();
        const metaAds = noCounts();
        for (const row of counted.rows) {
            for (const key of Object.keys(all) as (keyof VisitCounts)[]) {
                all[key] += Number(row[key]);
                if (row.from_meta_ad) metaAds[key] += Number(row[key]);
            }
        }
        return { all, meta_ads: metaAds, counting_since: first.rows[0]?.since ?? null };
    },
};
