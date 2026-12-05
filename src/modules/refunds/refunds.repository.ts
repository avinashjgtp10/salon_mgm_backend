import { PoolClient } from "pg";
import pool from "../../config/database";
import logger from "../../config/logger";
import { PriorRefundLine } from "./refunds.calc";
import { RefundMethodLeg, RefundRecord } from "./refunds.types";

type Db = Pick<PoolClient, "query">;

/**
 * Adds refunded_amount to appointment rows that have a refund, so the calendar can colour them.
 * Never fails the caller: the calendar must still load where the refunds table doesn't exist yet.
 */
export async function withRefundedAmounts<T extends { id: string }>(rows: T[]): Promise<T[]> {
    if (!rows.length) return rows;
    try {
        const result = await pool.query(
            `SELECT appointment_id, SUM(amount) AS total FROM refunds WHERE appointment_id = ANY($1) GROUP BY appointment_id`,
            [rows.map((r) => r.id)],
        );
        const totals = new Map<string, number>(result.rows.map((r: any) => [String(r.appointment_id), Number(r.total) || 0]));
        return rows.map((r) => (totals.has(String(r.id)) ? { ...r, refunded_amount: totals.get(String(r.id)) } : r));
    } catch (err: any) {
        if (err?.code !== "42P01") logger.warn("withRefundedAmounts failed", { error: err?.message });
        return rows;
    }
}

export const refundsRepository = {
    /** Money received for the bill (cash-like methods + eWallet), how much of it was gift card money, what is still due, and the latest tax breakdown. */
    async paymentTotals(appointmentId: string, db: Db = pool): Promise<{ received: number; giftCardPaid: number; due: number; taxBreakdown: unknown }> {
        // paid_amount never includes the eWallet part, so it is added back: that was the client's own money.
        // Membership wallet, reward points and referral credit are not.
        const { rows } = await db.query(
            // Read through to_jsonb so refunds keep working before Migration/add_gift_card_total_sale.sql adds the column.
            `SELECT paid_amount, ewallet_used, due_amount, tax_breakdown, to_jsonb(payments) ->> 'gift_card_used' AS gift_card_used
               FROM payments
              WHERE appointment_id = $1 AND status IN ('partial', 'completed')
              ORDER BY created_at DESC`,
            [appointmentId],
        );
        return {
            received: rows.reduce((s: number, r: any) => s + (Number(r.paid_amount) || 0) + (Number(r.ewallet_used) || 0), 0),
            giftCardPaid: rows.reduce((s: number, r: any) => s + (Number(r.gift_card_used) || 0), 0),
            due: Number(rows[0]?.due_amount) || 0,
            taxBreakdown: rows.find((r: any) => r.tax_breakdown)?.tax_breakdown ?? null,
        };
    },

    async refundedTotal(appointmentId: string, db: Db = pool): Promise<number> {
        const { rows } = await db.query(
            `SELECT COALESCE(SUM(amount), 0) AS total FROM refunds WHERE appointment_id = $1`,
            [appointmentId],
        );
        return Number(rows[0]?.total) || 0;
    },

    async refundedLines(appointmentId: string, db: Db = pool): Promise<PriorRefundLine[]> {
        const { rows } = await db.query(
            `SELECT ri.line_key, ri.quantity, ri.amount
               FROM refund_items ri
               JOIN refunds r ON r.id = ri.refund_id
              WHERE r.appointment_id = $1`,
            [appointmentId],
        );
        return rows;
    },

    async findByRequestId(salonId: string, requestId: string, db: Db = pool): Promise<{ id: string; appointment_id: string } | null> {
        const { rows } = await db.query(
            `SELECT id, appointment_id FROM refunds WHERE salon_id = $1 AND request_id = $2`,
            [salonId, requestId],
        );
        return rows[0] ?? null;
    },

    async insert(
        data: {
            salon_id: string; appointment_id: string; sale_id: string; client_id: string | null;
            amount: number; tax_amount: number; reason: string; payment_methods: RefundMethodLeg[];
            request_id: string; created_by: string;
        },
        db: Db,
    ): Promise<string> {
        const { rows } = await db.query(
            `INSERT INTO refunds
               (salon_id, appointment_id, sale_id, client_id, amount, tax_amount, reason, payment_methods, request_id, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
             RETURNING id`,
            [data.salon_id, data.appointment_id, data.sale_id, data.client_id, data.amount, data.tax_amount,
             data.reason, JSON.stringify(data.payment_methods), data.request_id, data.created_by],
        );
        return rows[0].id;
    },

    async insertItem(
        refundId: string,
        item: {
            line_key: string; item_type: string; item_id: string | null; name: string; staff_id: string | null;
            quantity: number; amount: number; tax_amount: number; restocked: boolean;
        },
        db: Db,
    ): Promise<void> {
        await db.query(
            `INSERT INTO refund_items (refund_id, line_key, item_type, item_id, name, staff_id, quantity, amount, tax_amount, restocked)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [refundId, item.line_key, item.item_type, item.item_id, item.name, item.staff_id,
             item.quantity, item.amount, item.tax_amount, item.restocked],
        );
    },

    /** Every refund made between two dates (inclusive), by the salon's own calendar. */
    async report(salonId: string, startDate: string, endDate: string, timeZone: string) {
        const { rows } = await pool.query(
            `SELECT r.id, r.appointment_id, r.amount, r.tax_amount, r.reason, r.payment_methods,
                    to_char(r.created_at AT TIME ZONE $4, 'YYYY-MM-DD HH24:MI') AS refunded_at,
                    s.invoice_number,
                    c.full_name AS client_name,
                    NULLIF(COALESCE(u.full_name, TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, ''))), '') AS created_by_name,
                    COALESCE((
                      SELECT json_agg(json_build_object(
                               'name', ri.name, 'item_type', ri.item_type, 'quantity', ri.quantity, 'amount', ri.amount, 'restocked', ri.restocked
                             ) ORDER BY ri.name)
                        FROM refund_items ri WHERE ri.refund_id = r.id
                    ), '[]'::json) AS items
               FROM refunds r
               LEFT JOIN sales s   ON s.id = r.sale_id
               LEFT JOIN clients c ON c.id = r.client_id
               LEFT JOIN users u   ON u.id = r.created_by
              WHERE r.salon_id = $1
                AND (r.created_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date
              ORDER BY r.created_at DESC`,
            [salonId, startDate, endDate, timeZone],
        );
        return rows.map((r: any) => ({ ...r, amount: Number(r.amount), tax_amount: Number(r.tax_amount) }));
    },

    async listByAppointment(appointmentId: string): Promise<RefundRecord[]> {
        const { rows } = await pool.query(
            `SELECT r.id, r.amount, r.tax_amount, r.reason, r.payment_methods, r.created_at,
                    NULLIF(COALESCE(u.full_name, TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, ''))), '') AS created_by_name,
                    COALESCE((
                      SELECT json_agg(json_build_object(
                               'name', ri.name, 'item_type', ri.item_type, 'quantity', ri.quantity, 'amount', ri.amount, 'restocked', ri.restocked
                             ) ORDER BY ri.name)
                        FROM refund_items ri WHERE ri.refund_id = r.id
                    ), '[]'::json) AS items
               FROM refunds r
               LEFT JOIN users u ON u.id = r.created_by
              WHERE r.appointment_id = $1
              ORDER BY r.created_at DESC`,
            [appointmentId],
        );
        return rows.map((r: any) => ({ ...r, amount: Number(r.amount), tax_amount: Number(r.tax_amount) }));
    },
};
