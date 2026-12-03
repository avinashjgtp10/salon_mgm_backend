import pool, { safeQuery } from "../../config/database";

// Money a client paid into their e-wallet, as it appears in cash counter and collection figures. It is money
// collected, not sales revenue: the sale is counted when the wallet is spent, and that spend is never counted as
// money collected.
//
// Only source_type 'topup' counts. Top-ups made before staff could choose a method were stored as 'manual' with a
// placeholder "cash", so they stay out of the totals and past counters don't move.
export const PAID_TOPUP_SOURCE = "topup";
const PAID = `w.type = 'topup' AND w.source_type = '${PAID_TOPUP_SOURCE}'`;

const SALON_TZ = `COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;

type Db = { query: (text: string, params?: any[]) => Promise<{ rows: any[] }> };

export type TopupsByMethod = Record<"cash" | "card" | "upi", { count: number; amount: number }>;

async function sumByMethod(db: Db, where: string, values: unknown[]): Promise<TopupsByMethod> {
    const { rows } = await db.query(
        `SELECT LOWER(w.payment_method) AS method, COUNT(*)::int AS count, SUM(w.amount) AS total
           FROM ewallet_ledger w
          WHERE w.salon_id = $1 AND ${PAID} AND ${where}
          GROUP BY 1`,
        values,
    );
    const totals: TopupsByMethod = { cash: { count: 0, amount: 0 }, card: { count: 0, amount: 0 }, upi: { count: 0, amount: 0 } };
    for (const row of rows) {
        if (row.method === "cash" || row.method === "card" || row.method === "upi") {
            totals[row.method as keyof TopupsByMethod] = { count: Number(row.count) || 0, amount: Number(row.total) || 0 };
        }
    }
    return totals;
}

/** Top-ups taken while a counter was open (opened_at to closed_at, or to now). */
export function topupsDuringShift(db: Db, salonId: string, openedAt: string | Date, closedAt: string | Date | null) {
    return sumByMethod(db, `w.created_at >= $2::timestamptz AND w.created_at <= COALESCE($3::timestamptz, NOW())`,
        [salonId, openedAt, closedAt]);
}

/** Top-ups taken on one of the salon's calendar dates. */
export function topupsOnDate(db: Db, salonId: string, dateIso: string, timeZone: string) {
    return sumByMethod(db, `(w.created_at AT TIME ZONE $3)::date = $2::date`, [salonId, dateIso, timeZone]);
}

/** Extra rows for the counter's cash entry list. Same $1 salon, $2 opened at, $3 closed at as that query. */
export const CASH_TOPUP_ENTRIES_UNION = `
          UNION ALL

          SELECT
            w.id::text AS id,
            w.created_at AS occurred_at,
            'E-Wallet Top-up' AS source,
            COALESCE(w.note, '') AS reference,
            COALESCE(c.full_name, 'Walk-in') AS client_name,
            w.amount::numeric AS amount
          FROM ewallet_ledger w
          LEFT JOIN clients c ON c.id = w.client_id
          WHERE w.salon_id = $1 AND ${PAID} AND LOWER(w.payment_method) = 'cash'
            AND w.created_at >= $2::timestamptz
            AND w.created_at <= COALESCE($3::timestamptz, NOW())`;

/** (payment_method, paid_amount) rows for a date range; $startIdx / $startIdx+1 are the start and end dates. */
export const topupCollectionRows = (startIdx: number) => `
         SELECT LOWER(w.payment_method) AS payment_method, w.amount::numeric AS paid_amount
         FROM ewallet_ledger w
         WHERE w.salon_id = $1 AND ${PAID}
           AND (w.created_at AT TIME ZONE ${SALON_TZ})::date BETWEEN $${startIdx}::date AND $${startIdx + 1}::date`;

/** Top-ups in an optional date range, newest first. `methods` are lower-cased names. */
export async function listTopups(salonId: string, filters: { start_date?: string; end_date?: string; methods?: string[] }) {
    const values: unknown[] = [salonId];
    const where = ["w.salon_id = $1", PAID];
    if (filters.start_date) { values.push(filters.start_date); where.push(`(w.created_at AT TIME ZONE ${SALON_TZ})::date >= $${values.length}::date`); }
    if (filters.end_date) { values.push(filters.end_date); where.push(`(w.created_at AT TIME ZONE ${SALON_TZ})::date <= $${values.length}::date`); }
    if (filters.methods?.length) { values.push(filters.methods); where.push(`LOWER(w.payment_method) = ANY($${values.length}::text[])`); }
    const { rows } = await safeQuery(() => pool.query(
        `SELECT w.id, TO_CHAR(w.created_at AT TIME ZONE ${SALON_TZ}, 'YYYY-MM-DD') AS date,
                COALESCE(c.full_name, '—') AS client_name, w.amount, w.payment_method, w.note
           FROM ewallet_ledger w
           LEFT JOIN clients c ON c.id = w.client_id
          WHERE ${where.join(" AND ")}
          ORDER BY w.created_at DESC`,
        values,
    ));
    return rows.map((r: any) => ({
        id: String(r.id), date: r.date as string, client_name: r.client_name as string,
        amount: Number(r.amount) || 0, payment_method: r.payment_method as string, note: (r.note ?? null) as string | null,
    }));
}
