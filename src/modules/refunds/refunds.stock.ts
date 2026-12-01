// Putting a refunded product back on the shelf, only when staff choose to.
// Stock is only returned if this sale really took it out ('sale' ledger rows
// tagged sale_id:X, see stockLedgerRepository.deductForSale), and never more
// than it took. Quantities in the ledger are base units (ml/g for bottles).

import { PoolClient } from "pg";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";

type Db = Pick<PoolClient, "query">;
type Stock = { branchId: string; left: number };

/** Per product: how much of what this sale took out has not been returned yet. */
export async function returnableStock(salonId: string, saleId: string, db: Db = pool): Promise<Map<string, Stock>> {
    const { rows } = await db.query(
        `SELECT product_id,
                MAX(branch_id::text) FILTER (WHERE transaction_type = 'sale') AS branch_id,
                -SUM(quantity) AS remaining
           FROM stock_ledger
          WHERE salon_id = $1
            AND ((transaction_type = 'sale' AND notes = $2)
              OR (transaction_type = 'return'
                  AND notes IN (SELECT 'refund_id:' || r.id::text FROM refunds r WHERE r.sale_id = $3)))
          GROUP BY product_id`,
        [salonId, `sale_id:${saleId}`, saleId],
    );
    return new Map(
        rows
            .filter((r: any) => r.branch_id && Number(r.remaining) > 0)
            .map((r: any) => [String(r.product_id), { branchId: r.branch_id, left: Number(r.remaining) }]),
    );
}

/** Must run inside the refund's transaction. */
export async function returnToStock(db: Db, params: {
    salonId: string; saleId: string; refundId: string; reference: string | null;
    productId: string; name: string; quantity: number; userId: string;
}): Promise<void> {
    const { salonId, saleId, refundId, reference, productId, name, quantity, userId } = params;

    const { rows } = await db.query(
        `SELECT COALESCE(amount, 0) AS amount, bottle_size FROM products WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
        [productId, salonId],
    );
    if (!rows.length) throw new AppError(409, `'${name}' is no longer in your products, so it can't be returned to stock`, "CANNOT_RESTOCK");

    const stock = (await returnableStock(salonId, saleId, db)).get(productId);
    const bottleSize = Number(rows[0].bottle_size) || 0;
    const units = quantity * (bottleSize > 0 ? bottleSize : 1);
    if (!stock || units > stock.left + 0.001) {
        throw new AppError(409, `'${name}' can't be returned to stock: this sale didn't take that much out`, "CANNOT_RESTOCK");
    }

    const balanceAfter = Number(rows[0].amount) + units;
    await db.query(
        `INSERT INTO stock_ledger (salon_id, branch_id, product_id, transaction_type, reference, quantity, balance_after, notes, created_by)
         VALUES ($1,$2,$3,'return',$4,$5,$6,$7,$8)`,
        [salonId, stock.branchId, productId, reference || "Refund", units, balanceAfter, `refund_id:${refundId}`, userId],
    );
    await db.query(`UPDATE products SET amount = $1, updated_at = NOW() WHERE id = $2`, [balanceAfter, productId]);
}
