// How much stock each consumable usage record really moved. Usage can be larger than what is in stock (billing is never
// blocked for it), and then stock stops at zero: the record's `qty` is what was USED, `deducted_qty` is what actually
// LEFT stock (for a return row: what actually came back). Only the latter is ever given back.
// Needs Migration/add_consumable_usage_deducted_qty.sql. Where the figure is unknown (older records), nothing is guessed.
import { stockQty } from "./stock-ledger.write";

type Db = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

/** Whether the column is there. Asked first, so recording usage works before the migration has been run. */
export async function tracksDeductedQty(db: Db): Promise<boolean> {
    const { rows } = await db.query(
        `SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('consumable_usage') AND attname = 'deducted_qty' AND NOT attisdropped`,
    );
    return rows.length > 0;
}

/** Writes the figure on the row just inserted (a no-op without the column). */
export async function setDeductedQty(db: Db, usageId: string | undefined, quantity: number): Promise<void> {
    if (usageId) await db.query(`UPDATE consumable_usage SET deducted_qty = $1 WHERE id = $2`, [stockQty(quantity), usageId]);
}

/** Shares what really left stock among the lines that asked for it, in order. */
export function shareDeducted(requested: number[], moved: number): number[] {
    let left = Math.max(0, moved);
    return requested.map((q) => {
        const share = stockQty(Math.min(Math.max(0, q), left));
        left = stockQty(left - share);
        return share;
    });
}

export interface ServiceRowUsage {
    /** What this appointment's service row is recorded as using, after earlier returns. */
    used: number;
    /** How much stock it still holds: what really left, less what really came back. Unknown figures count as nothing. */
    held: number;
}

/**
 * For one product on one appointment service row. Call it with the product row locked, so two returns take turns.
 * `to_jsonb(cu)->>'deducted_qty'` is NULL both for an unknown figure and where the column doesn't exist yet.
 */
export async function serviceRowUsage(db: Db, salonId: string, bookingId: string, serviceRowId: string | null, productId: string): Promise<ServiceRowUsage> {
    const { rows } = await db.query(
        `SELECT COALESCE(SUM(CASE WHEN cu.direction = 'deduct' THEN cu.qty ELSE -cu.qty END), 0) AS used,
                COALESCE(SUM(CASE WHEN cu.direction = 'deduct' THEN 1 ELSE -1 END * COALESCE((to_jsonb(cu)->>'deducted_qty')::numeric, 0)), 0) AS held
           FROM consumable_usage cu
          WHERE cu.salon_id = $1 AND cu.booking_id = $2 AND cu.product_id = $3 AND cu.service_row_id IS NOT DISTINCT FROM $4`,
        [salonId, bookingId, productId, serviceRowId],
    );
    return { used: Math.max(0, Number(rows[0]?.used) || 0), held: Math.max(0, Number(rows[0]?.held) || 0) };
}

/**
 * Lowering a row's usage by `by`: stock comes back only for the part of what it holds that the new usage no longer
 * covers. Example: used 100 with 30 in stock holds 30. Lowering to 60 returns nothing; lowering to 10 returns 20.
 */
export function returnableOnReduce(usage: ServiceRowUsage, by: number): number {
    const newUsed = Math.max(0, usage.used - by);
    return stockQty(Math.min(Math.max(0, usage.held - newUsed), Math.max(0, by)));
}
