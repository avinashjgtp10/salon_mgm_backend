import type { PoolClient } from "pg";
import pool from "../../config/database";
import { getSalonTimezone } from "../../config/salonTimezone";

export type HoldStatus = "AWAITING_PAYMENT" | "PROCESSING" | "PAID" | "EXPIRED" | "REFUNDED" | "FAILED";

export type BookingHold = {
    id: string;
    salon_id: string;
    status: HoldStatus;
    request: any;
    scheduled_at: string;
    lines: Array<{ staff_id: string; duration_minutes: number }>;
    travel_minutes: number;
    amount: string | number;
    currency: string;
    appointment_id: string | null;
    failure_reason: string | null;
    expires_at: string;
};

/** A hold keeps its slot only while the client can still be paying. */
const LIVE = `h.status IN ('AWAITING_PAYMENT', 'PROCESSING') AND h.expires_at > NOW()`;

/** An older database without the holds table simply has no holds, so ordinary online booking keeps working. */
const isMissingSchema = (err: any) => err?.code === "42P01" || err?.code === "42703";

export const bookingHoldsRepository = {
    async create(client: PoolClient, h: {
        salonId: string; request: unknown; scheduledAt: string; lines: Array<{ staff_id: string; duration_minutes: number }>;
        travelMinutes: number; amount: number; currency: string; holdMinutes: number;
    }): Promise<BookingHold> {
        const { rows } = await client.query(
            `INSERT INTO online_booking_holds (salon_id, request, scheduled_at, lines, travel_minutes, amount, currency, expires_at)
             VALUES ($1, $2::jsonb, $3, $4::jsonb, $5, $6, $7, NOW() + ($8 || ' minutes')::interval)
             RETURNING *`,
            [h.salonId, JSON.stringify(h.request), h.scheduledAt, JSON.stringify(h.lines), h.travelMinutes, h.amount, h.currency, String(h.holdMinutes)],
        );
        return rows[0];
    },

    async findById(id: string): Promise<BookingHold | null> {
        const { rows } = await pool.query(`SELECT * FROM online_booking_holds WHERE id = $1`, [id]);
        return rows[0] ?? null;
    },

    /**
     * Same question hasAppointmentOverlap asks, for held slots: does this stylist have a live hold
     * overlapping [startMinute, endMinute) on this local date? `excludeId` lets a hold's own payment
     * turn it into its appointment without being blocked by itself.
     */
    async hasOverlap(p: {
        salonId: string; staffId: string; dateStr: string; startMinute: number; endMinute: number; excludeId?: string | null;
    }, client?: PoolClient): Promise<boolean> {
        const db = client ?? pool;
        const tz = await getSalonTimezone(p.salonId);
        try {
            const { rows } = await db.query(
                `SELECT 1
                   FROM online_booking_holds h,
                        jsonb_to_recordset(h.lines) AS l(staff_id text, duration_minutes int)
                  WHERE h.salon_id = $1 AND ${LIVE}
                    AND l.staff_id = $2
                    AND ($6::uuid IS NULL OR h.id <> $6::uuid)
                    AND (h.scheduled_at AT TIME ZONE $7) >= $3::date
                    AND (h.scheduled_at AT TIME ZONE $7) <  ($3::date + INTERVAL '1 day')
                    AND (EXTRACT(HOUR FROM (h.scheduled_at AT TIME ZONE $7)) * 60 + EXTRACT(MINUTE FROM (h.scheduled_at AT TIME ZONE $7)) - h.travel_minutes) < $5
                    AND (EXTRACT(HOUR FROM (h.scheduled_at AT TIME ZONE $7)) * 60 + EXTRACT(MINUTE FROM (h.scheduled_at AT TIME ZONE $7)) + COALESCE(l.duration_minutes, 30) + h.travel_minutes) > $4
                  LIMIT 1`,
                [p.salonId, p.staffId, p.dateStr, p.startMinute, p.endMinute, p.excludeId ?? null, tz],
            );
            return rows.length > 0;
        } catch (err) {
            if (isMissingSchema(err)) return false;
            throw err;
        }
    },

    /** Live holds for a day, shaped like the appointment rows the public slot list already reads. */
    async listLiveForDate(salonId: string, dateStr: string) {
        const tz = await getSalonTimezone(salonId);
        try {
            const { rows } = await pool.query(
                `SELECT h.id, l.staff_id, h.travel_minutes,
                        (EXTRACT(HOUR FROM (h.scheduled_at AT TIME ZONE $3)) * 60 + EXTRACT(MINUTE FROM (h.scheduled_at AT TIME ZONE $3)))::int AS start_minute,
                        COALESCE(l.duration_minutes, 30) AS duration_minutes,
                        '{}'::text[] AS co_staff_ids
                   FROM online_booking_holds h,
                        jsonb_to_recordset(h.lines) AS l(staff_id text, duration_minutes int)
                  WHERE h.salon_id = $1 AND ${LIVE}
                    AND (h.scheduled_at AT TIME ZONE $3) >= $2::date
                    AND (h.scheduled_at AT TIME ZONE $3) <  ($2::date + INTERVAL '1 day')`,
                [salonId, dateStr, tz],
            );
            return rows;
        } catch (err) {
            if (isMissingSchema(err)) return [];
            throw err;
        }
    },

    /** Atomic: only the caller that moves the hold out of `from` gets it back. */
    async transition(id: string, from: HoldStatus[], to: HoldStatus, extra: { reason?: string | null } = {}): Promise<BookingHold | null> {
        const { rows } = await pool.query(
            `UPDATE online_booking_holds
                SET status = $3, failure_reason = COALESCE($4, failure_reason), updated_at = NOW()
              WHERE id = $1 AND status = ANY($2::text[])
              RETURNING *`,
            [id, from, to, extra.reason ?? null],
        );
        return rows[0] ?? null;
    },

    async attachAppointment(id: string, appointmentId: string): Promise<void> {
        await pool.query(`UPDATE online_booking_holds SET appointment_id = $2, updated_at = NOW() WHERE id = $1`, [id, appointmentId]);
    },

    /** Unpaid holds past their time stop blocking the slot. Returns how many were released. */
    async expireStale(): Promise<number> {
        try {
            const { rowCount } = await pool.query(
                `UPDATE online_booking_holds SET status = 'EXPIRED', updated_at = NOW()
                  WHERE status = 'AWAITING_PAYMENT' AND expires_at < NOW()`,
            );
            return rowCount ?? 0;
        } catch (err) {
            if (isMissingSchema(err)) return 0;
            throw err;
        }
    },

    /** Paid-and-captured holds whose appointment never got created (server stopped midway). */
    async listStuckProcessing(minutes: number): Promise<BookingHold[]> {
        const { rows } = await pool.query(
            `SELECT * FROM online_booking_holds WHERE status = 'PROCESSING' AND updated_at < NOW() - ($1 || ' minutes')::interval LIMIT 50`,
            [String(minutes)],
        );
        return rows;
    },
};
