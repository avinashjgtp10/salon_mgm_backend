import pool, { safeQuery } from "../../config/database";

// Money a client paid into their e-wallet, as it appears in cash counter and collection figures. It is money
// collected, not sales revenue: the sale is counted when the wallet is spent, and that spend is never counted as
// money collected. (A gift card is different: it is sold on its own bill, see below.)
//
// Only source_type 'topup' counts. Top-ups made before staff could choose a method were stored as 'manual' with a
// placeholder "cash", so they stay out of the totals and past counters don't move.
export const PAID_TOPUP_SOURCE = "topup";
const PAID = `w.type = 'topup' AND w.source_type = '${PAID_TOPUP_SOURCE}'`;

// A gift card is sold on a bill but takes no payment row, so figures built from payments (cash counter, collection
// lists) count it from here. Figures built from bills already include it and must ask for unbilled cards only.
// Redeeming one writes a wallet entry with its own source_type, which is never counted again.
let giftCards = { table: false, bills: false };
/** Cached once complete, so the cash counter keeps working before the gift card migrations are run. */
async function giftCardSetup(): Promise<typeof giftCards> {
    if (!giftCards.bills) {
        const { rows } = await pool.query(
            `SELECT column_name FROM information_schema.columns WHERE table_name = 'gift_cards' AND column_name IN ('id', 'sale_id')`,
        );
        giftCards = { table: rows.length > 0, bills: rows.some((r: any) => r.column_name === "sale_id") };
    }
    return giftCards;
}

/** Everything paid into wallets or for gift cards, usable as `FROM <this> w`. */
async function paidMoney({ unbilledOnly = false } = {}): Promise<string> {
    const topups = `SELECT w.id::text AS id, w.salon_id, w.client_id, w.amount::numeric AS amount, w.payment_method, w.note, w.created_at,
              'E-Wallet Top-up'::text AS source, NULL::text AS payer
         FROM ewallet_ledger w WHERE ${PAID}`;
    const cards = await giftCardSetup();
    if (!cards.table) return `(${topups})`;
    return `(${topups}
       UNION ALL
       SELECT g.id::text, g.salon_id, g.buyer_client_id, g.amount::numeric, g.payment_method, ('Gift card ' || g.code), g.sold_at,
              'Gift Card'::text, g.buyer_name::text
         FROM gift_cards g WHERE g.status <> 'cancelled'${unbilledOnly && cards.bills ? " AND g.sale_id IS NULL" : ""})`;
}

const SALON_TZ = `COALESCE((SELECT NULLIF(timezone, '') FROM salons WHERE id = $1), 'Asia/Kolkata')`;

type Db = { query: (text: string, params?: any[]) => Promise<{ rows: any[] }> };

export type TopupsByMethod = Record<"cash" | "card" | "upi", { count: number; amount: number }>;

async function sumByMethod(db: Db, where: string, values: unknown[]): Promise<TopupsByMethod> {
    const { rows } = await db.query(
        `SELECT LOWER(w.payment_method) AS method, COUNT(*)::int AS count, SUM(w.amount) AS total
           FROM ${await paidMoney()} w
          WHERE w.salon_id = $1 AND ${where}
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
export const cashTopupEntriesUnion = async () => `
          UNION ALL

          SELECT
            w.id AS id,
            w.created_at AS occurred_at,
            w.source AS source,
            COALESCE(w.note, '') AS reference,
            COALESCE(c.full_name, w.payer, 'Walk-in') AS client_name,
            w.amount AS amount
          FROM ${await paidMoney()} w
          LEFT JOIN clients c ON c.id = w.client_id
          WHERE w.salon_id = $1 AND LOWER(w.payment_method) = 'cash'
            AND w.created_at >= $2::timestamptz
            AND w.created_at <= COALESCE($3::timestamptz, NOW())`;

/**
 * (payment_method, paid_amount) rows for a date range, to add to figures built from bills; $startIdx / $startIdx+1 are
 * the start and end dates.
 */
export const topupCollectionRows = async (startIdx: number) => `
         SELECT LOWER(w.payment_method) AS payment_method, w.amount AS paid_amount
         FROM ${await paidMoney({ unbilledOnly: true })} w
         WHERE w.salon_id = $1
           AND (w.created_at AT TIME ZONE ${SALON_TZ})::date BETWEEN $${startIdx}::date AND $${startIdx + 1}::date`;

/** Top-ups in an optional date range, newest first. `methods` are lower-cased names. */
export async function listTopups(salonId: string, filters: { start_date?: string; end_date?: string; methods?: string[] }) {
    const values: unknown[] = [salonId];
    const where = ["w.salon_id = $1"];
    if (filters.start_date) { values.push(filters.start_date); where.push(`(w.created_at AT TIME ZONE ${SALON_TZ})::date >= $${values.length}::date`); }
    if (filters.end_date) { values.push(filters.end_date); where.push(`(w.created_at AT TIME ZONE ${SALON_TZ})::date <= $${values.length}::date`); }
    if (filters.methods?.length) { values.push(filters.methods); where.push(`LOWER(w.payment_method) = ANY($${values.length}::text[])`); }
    const source = await paidMoney();
    const { rows } = await safeQuery(() => pool.query(
        `SELECT w.id, TO_CHAR(w.created_at AT TIME ZONE ${SALON_TZ}, 'YYYY-MM-DD') AS date,
                COALESCE(c.full_name, w.payer, '—') AS client_name, w.amount, w.payment_method, w.note, w.source
           FROM ${source} w
           LEFT JOIN clients c ON c.id = w.client_id
          WHERE ${where.join(" AND ")}
          ORDER BY w.created_at DESC`,
        values,
    ));
    return rows.map((r: any) => ({
        id: String(r.id), date: r.date as string, client_name: r.client_name as string,
        amount: Number(r.amount) || 0, payment_method: r.payment_method as string, note: (r.note ?? null) as string | null,
        source: r.source as string,
    }));
}

/**
 * What e-wallet money does to REVENUE, as (salon_id, client_id, event_at, amount) rows to add to figures built from
 * bills. A paid top-up is revenue on the day it is collected, so the wallet part of a later bill comes off again
 * (otherwise the same money counts twice). Free credit (referral, bonus, adjustment) never adds anything.
 * `salons` is the condition on salon_id, e.g. "= $1". A bill's wallet part is dated like the bill itself.
 */
export const walletRevenueRows = async (salons: string) => `
          SELECT w.salon_id, w.client_id, w.created_at AS event_at, w.amount AS amount
            FROM ${await paidMoney({ unbilledOnly: true })} w
           WHERE w.salon_id ${salons}
          UNION ALL
          SELECT p.salon_id, a.client_id, COALESCE(a.scheduled_at, p.created_at), -LEAST(p.ewallet_used, p.paid_amount)
            FROM payments p
            JOIN appointments a ON a.id = p.appointment_id
           WHERE p.salon_id ${salons} AND p.ewallet_used > 0 AND p.status IN ('completed', 'partial')
             AND a.deleted_at IS NULL AND a.status NOT IN ('cancelled', 'no-show')
             AND (p.status = 'partial' OR EXISTS (SELECT 1 FROM sales s2 WHERE s2.appointment_id = a.id AND s2.status = 'completed'))
          UNION ALL
          SELECT s.salon_id, s.client_id, s.created_at, -ROUND(s.total_amount)
            FROM sales s
           WHERE s.salon_id ${salons} AND s.appointment_id IS NULL AND s.status = 'completed'
             AND LOWER(s.payment_method) IN ('ewallet', 'wallet')`;
