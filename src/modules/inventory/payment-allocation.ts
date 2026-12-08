// How a supplier's payments are shared out over that supplier's bills (purchases). ONE rule, used by every screen that shows a bill as
// paid / due, so they can never disagree:
//   1. Money a payment was made FOR specific bills (supplier_payment_allocations) goes to exactly those bills.
//   2. Whatever is left of the payments (older payments, or payments with no bill ticked) clears the remaining dues oldest bill first.

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

const cents = (n: number) => Math.round(n * 100) / 100;

/** Whether Migration/add_supplier_payment_allocations.sql has been run. */
export async function hasAllocationTable(db: Db): Promise<boolean> {
    const { rows } = await db.query(`SELECT to_regclass('supplier_payment_allocations') IS NOT NULL AS present`);
    return rows[0]?.present === true;
}

/** Money earmarked for each bill, summed over all payments. Empty (not an error) before the migration has been run. */
export async function loadAllocations(db: Db, salonId: string, supplierIds: string[]): Promise<Map<string, number>> {
    if (!supplierIds.length || !(await hasAllocationTable(db))) return new Map();
    const { rows } = await db.query(
        `SELECT a.purchase_id, SUM(a.amount)::float8 AS amount
           FROM supplier_payment_allocations a
           JOIN purchases p ON p.id = a.purchase_id
          WHERE a.salon_id = $1 AND p.supplier_id = ANY($2::uuid[])
          GROUP BY a.purchase_id`,
        [salonId, supplierIds],
    );
    return new Map(rows.map((r) => [r.purchase_id, Number(r.amount) || 0]));
}

/** Hands `amount` to the chosen bills, oldest first, never more than each one still owes. `left` is what no chosen bill could take. */
export function splitOverBills(amount: number, bills: { id: string; due: number }[]): { allocations: { purchase_id: string; amount: number }[]; left: number } {
    let left = cents(amount);
    const allocations: { purchase_id: string; amount: number }[] = [];
    for (const b of bills) {
        const take = Math.min(left, Math.max(0, cents(b.due)));
        if (take <= 0) continue;
        allocations.push({ purchase_id: b.id, amount: cents(take) });
        left = cents(left - take);
    }
    return { allocations, left };
}

/**
 * @param bills      one supplier's bills, oldest first
 * @param totalPaid  everything paid to that supplier
 * @param earmarked  money tied to a particular bill (see loadAllocations)
 * @returns          how much of each bill is paid
 */
export function allocatePayments(
    bills: { id: string; total: number }[],
    totalPaid: number,
    earmarked: Map<string, number>,
): Map<string, number> {
    const paid = new Map<string, number>();
    let earmarkedTotal = 0;
    for (const b of bills) {
        const tied = earmarked.get(b.id) ?? 0;
        earmarkedTotal += tied;
        paid.set(b.id, Math.min(tied, b.total));
    }
    // What no bill was named for. (Earmarked money above a bill's own total is not carried over: it was only ever for that bill.)
    let general = Math.max(0, totalPaid - earmarkedTotal);
    for (const b of bills) {
        const room = b.total - (paid.get(b.id) ?? 0);
        const applied = Math.min(general, Math.max(0, room));
        general -= applied;
        paid.set(b.id, cents((paid.get(b.id) ?? 0) + applied));
    }
    return paid;
}
