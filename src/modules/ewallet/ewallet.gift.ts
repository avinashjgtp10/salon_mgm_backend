import type { PoolClient } from "pg";
import pool from "../../config/database";

// Which part of a wallet is gift card money. A card is already in Total Sale through its own bill, so the part of a later
// bill paid with that money is taken off. Gift money is spent before any other money in the wallet.
type Db = Pick<PoolClient, "query">;

let ready = false;
/** Cached once seen, so wallets and reports keep working before Migration/add_gift_card_total_sale.sql is run. */
export async function giftTrackingReady(): Promise<boolean> {
    if (!ready) {
        const { rows } = await pool.query(
            `SELECT 1 FROM information_schema.columns
              WHERE (table_name = 'ewallet_ledger' AND column_name = 'gift_amount')
                 OR (table_name = 'payments' AND column_name = 'gift_card_used')`,
        );
        ready = rows.length === 2;
    }
    return ready;
}

/** A redeemed card's value arriving in the wallet. */
export async function markGiftCredit(db: Db, ledgerId: string, amount: number): Promise<void> {
    if (!(amount > 0) || !(await giftTrackingReady())) return;
    await db.query(`UPDATE ewallet_ledger SET gift_amount = $2 WHERE id = $1`, [ledgerId, amount]);
}

/** Money leaving the wallet: takes gift money first, and notes it on the payment it paid for. */
export async function markGiftSpend(db: Db, params: { ledgerId: string; clientId: string; amount: number; paymentId: string | null }): Promise<void> {
    if (!(await giftTrackingReady())) return;
    const { rows } = await db.query(
        `UPDATE ewallet_ledger
            SET gift_amount = -LEAST($3::numeric, GREATEST(0,
                  (SELECT COALESCE(SUM(gift_amount), 0) FROM ewallet_ledger WHERE client_id = $2 AND id <> $1)))
          WHERE id = $1
          RETURNING -gift_amount AS spent`,
        [params.ledgerId, params.clientId, params.amount],
    );
    const spent = Number(rows[0]?.spent) || 0;
    if (spent > 0 && params.paymentId) {
        await db.query(`UPDATE payments SET gift_card_used = $2 WHERE id = $1`, [params.paymentId, spent]);
    }
}

/**
 * A bill's price for Total Sale: `price` less the part paid with gift card money (in proportion when `price` leaves out
 * tax). `paid` is that gift card money. Needs `sales s` in the query.
 */
export async function totalSaleSql(price: string): Promise<{ price: string; paid: string }> {
    if (!(await giftTrackingReady())) return { price, paid: "0" };
    // "public." keeps the reports' after-refunds rewrite off this: the column isn't changed by a refund, and the price it
    // is taken from (s.total_amount) already is.
    const used = `(SELECT COALESCE(SUM(gp.gift_card_used), 0) FROM public.payments gp
                    WHERE gp.appointment_id = s.appointment_id AND gp.gift_card_used > 0)`;
    const paid = `LEAST(${used}, s.total_amount::numeric)`;
    return { price: `(${price} - COALESCE(${paid} * ${price} / NULLIF(s.total_amount::numeric, 0), 0))`, paid };
}
