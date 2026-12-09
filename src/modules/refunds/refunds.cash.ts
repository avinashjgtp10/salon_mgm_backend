import { hasRefundsTable } from "./refunds.netPool";

// The cash counter is the exception to "a refund comes off the original bill":
// money leaves the drawer on the day it is handed back, and an old day's counted
// cash must not change. So the counter keeps reading payments as recorded (never
// through netPool) and takes refunds off by the time they were MADE, using the
// method(s) the money was returned by — not how the bill was first paid.

// Satisfied by the pool, a transaction client, and the counter's own client type.
type Db = { query: (text: string, params?: any[]) => Promise<{ rows: any[] }> };

export type RefundedByMethod = { cash: number; card: number; upi: number };

const NONE: RefundedByMethod = { cash: 0, card: 0, upi: 0 };

async function sumByMethod(db: Db, where: string, values: unknown[]): Promise<RefundedByMethod> {
    const { rows } = await db.query(
        `SELECT LOWER(leg->>'method') AS method, SUM((leg->>'amount')::numeric) AS total
           FROM refunds r
           CROSS JOIN LATERAL jsonb_array_elements(r.payment_methods) AS leg
          WHERE r.salon_id = $1 AND ${where}
          GROUP BY 1`,
        values,
    );
    const totals = { ...NONE };
    for (const row of rows as { method: string; total: string }[]) {
        if (row.method === "cash" || row.method === "card" || row.method === "upi") totals[row.method] = Number(row.total) || 0;
    }
    return totals;
}

/** Refunds made while a counter was open (opened_at to closed_at, or to now). */
export async function refundedDuringShift(
    db: Db, salonId: string, openedAt: string | Date, closedAt: string | Date | null,
): Promise<RefundedByMethod> {
    if (!(await hasRefundsTable())) return NONE;
    return sumByMethod(db, `r.created_at >= $2::timestamptz AND r.created_at <= COALESCE($3::timestamptz, NOW())`,
        [salonId, openedAt, closedAt]);
}

/** Refunds made on one of the salon's calendar dates. */
export async function refundedOnDate(db: Db, salonId: string, dateIso: string, timeZone: string): Promise<RefundedByMethod> {
    if (!(await hasRefundsTable())) return NONE;
    return sumByMethod(db, `(r.created_at AT TIME ZONE $3)::date = $2::date`, [salonId, dateIso, timeZone]);
}

/**
 * Extra rows for the counter's cash entry list: each cash refund as a negative
 * amount, so the list still adds up to Cash Revenue. Same $1 salon, $2 opened
 * at, $3 closed at as that query. Empty where the refunds table doesn't exist.
 */
export async function cashRefundEntriesUnion(): Promise<string> {
    if (!(await hasRefundsTable())) return "";
    return `
          UNION ALL

          SELECT
            r.id::text AS id,
            r.created_at AS occurred_at,
            'Refund' AS source,
            COALESCE((SELECT s.invoice_number FROM sales s WHERE s.id = r.sale_id), '') AS reference,
            COALESCE((SELECT c.full_name FROM clients c WHERE c.id = r.client_id), 'Walk-in') AS client_name,
            -(SELECT COALESCE(SUM((leg->>'amount')::numeric), 0)
                FROM jsonb_array_elements(r.payment_methods) AS leg
               WHERE LOWER(leg->>'method') = 'cash') AS amount
          FROM refunds r
          WHERE r.salon_id = $1
            AND r.created_at >= $2::timestamptz
            AND r.created_at <= COALESCE($3::timestamptz, NOW())`;
}
