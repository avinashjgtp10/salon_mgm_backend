// The stock a sale holds. One rule for every path (checkout, bill edit, cancel, refund, delete): make what the Stock
// Ledger shows this sale has taken match what the sale should hold NOW. Because it compares before it changes anything,
// running it again does nothing, and it only ever gives back stock the ledger shows this sale took.
import logger from "../../config/logger";
import { AppError } from "../../middleware/error.middleware";
import type { PoolClient } from "pg";
import { inventoryAlertsService } from "./inventory-alerts.service";
import { stockQty, writeStockLedger } from "./stock-ledger.write";

/** Written in the notes of every ledger row of a sale. It is how a sale's own movements are found. */
export const saleStockTag = (saleId: string): string => `sale_id:${saleId}`;

/** A sale in one of these states holds no stock. */
const NO_STOCK_STATUSES = new Set(["draft", "cancelled", "refunded"]);
export const holdsStock = (status: unknown): boolean => !NO_STOCK_STATUSES.has(String(status));

/** Units sold per product, as the sale's lines stand right now. */
export async function saleProductUnits(client: PoolClient, saleId: string): Promise<Map<string, number>> {
    const { rows } = await client.query(
        `SELECT item_id, SUM(quantity) AS units FROM sale_items
          WHERE sale_id = $1 AND item_type = 'product' AND item_id IS NOT NULL
          GROUP BY item_id`,
        [saleId],
    );
    return new Map(rows.map((r: any) => [r.item_id, Math.max(0, Number(r.units) || 0)]));
}

type Db = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

/**
 * Selling more than is in stock is refused, unless this salon has been explicitly set to allow negative stock
 * (Migration/create_salon_stock_rules.sql). No table or no row means NOT allowed.
 */
export async function allowsNegativeStock(db: Db, salonId: string): Promise<boolean> {
    // Asked first: querying a table that doesn't exist would break the caller's transaction.
    const { rows: found } = await db.query(`SELECT to_regclass('salon_stock_rules') IS NOT NULL AS present`);
    if (!found[0]?.present) return false;
    const { rows } = await db.query(`SELECT allow_negative_stock FROM salon_stock_rules WHERE salon_id = $1`, [salonId]);
    return rows[0]?.allow_negative_stock === true;
}

/** Quantities in the units a bill counts (bottles for a bottle product). */
const notEnoughStock = (shortages: { name: string; needed: number; available: number }[]) =>
    new AppError(
        409,
        `Not enough stock: ${shortages.map((s) => `"${s.name}" needs ${s.needed}, only ${s.available} available`).join("; ")}.`,
        "INSUFFICIENT_STOCK",
    );
const billUnits = (base: number, perUnit: number) => stockQty(Math.max(0, base) / perUnit);

export interface BillProductLine {
    product_id?: string | null;
    quantity?: unknown;
    qty?: unknown;
}
const unitsPerProduct = (lines: BillProductLine[]): Map<string, number> => {
    const units = new Map<string, number>();
    for (const l of lines) {
        if (l.product_id) units.set(l.product_id, (units.get(l.product_id) ?? 0) + (Number(l.quantity) || Number(l.qty) || 1));
    }
    return units;
};

/**
 * The early check, made BEFORE any money is recorded or a bill is changed, so a refusal leaves nothing behind. It locks
 * nothing: the check that cannot be raced is in syncSaleStock, under the product lock.
 * With `previous` (a bill edit) only what the edit adds needs to be in stock. Without it (a payment), what the bill's
 * sale has already taken is not needed again.
 */
export async function assertStockForBill(
    db: Db, salonId: string, appointmentId: string, lines: BillProductLine[], previous?: BillProductLine[],
): Promise<void> {
    const wanted = unitsPerProduct(lines);
    if (!wanted.size) return;
    const before = previous ? unitsPerProduct(previous) : null;
    // A payment on an imported past bill takes no stock (see syncSaleStock), so none is required. An edit still is checked.
    if (!before) {
        const { rows } = await db.query(
            `SELECT 1 FROM sales s WHERE s.appointment_id = $1 AND to_jsonb(s) ->> 'import_batch_id' IS NOT NULL LIMIT 1`,
            [appointmentId],
        );
        if (rows.length) return;
    }
    const taken = new Map<string, number>(
        before ? [] : (await heldRows(db, [appointmentId], salonId)).map((r) => [r.product_id, Number(r.held)]),
    );
    const { rows: products } = await db.query(
        `SELECT id, name, COALESCE(amount, 0) AS amount, bottle_size FROM products WHERE id = ANY($1::uuid[]) AND salon_id = $2`,
        [[...wanted.keys()], salonId],
    );
    const shortages: { name: string; needed: number; available: number }[] = [];
    for (const p of products) {
        const perUnit = Number(p.bottle_size) > 0 ? Number(p.bottle_size) : 1;
        const needed = stockQty(before
            ? (wanted.get(p.id)! - (before.get(p.id) ?? 0)) * perUnit
            : wanted.get(p.id)! * perUnit - (taken.get(p.id) ?? 0));
        if (needed > 0 && needed - Number(p.amount) > 0.0005) {
            shortages.push({ name: p.name, needed: billUnits(needed, perUnit), available: billUnits(Number(p.amount), perUnit) });
        }
    }
    if (shortages.length && !(await allowsNegativeStock(db, salonId))) throw notEnoughStock(shortages);
}

/**
 * "reject" refuses the whole save when there isn't enough stock. "clamp" is for when refusing would lose a record of
 * something that already happened (money already taken): the sale is saved, stock stops at zero, and the shortfall is
 * logged for someone to check. Neither lets stock go below zero.
 */
export type StockShortfall = "reject" | "clamp";

export interface SyncSaleStockOptions {
    /** What to do when there isn't enough stock. Default "reject". */
    shortfall?: StockShortfall;
    /** The sale is about to be deleted: give back everything it took. */
    release?: boolean;
    /**
     * Checkout's own stock step: it never gives stock back for a cancelled or refunded sale. Cancelling does that itself,
     * and staff may have chosen to keep the products out of stock.
     */
    fromCheckout?: boolean;
    /**
     * For a bill edit: the units per product BEFORE the lines were changed (read under the sale's lock). Only the difference
     * is applied: added units are taken, removed ones given back (never more than the sale took). Lines that didn't change
     * are left alone, so a bill with no stock record (an older one, say) isn't deducted again. Saving twice changes nothing.
     */
    unitsBefore?: Map<string, number>;
    /** For status changes: leave alone a sale that never took stock through the ledger (older sales, for example). */
    onlyIfTracked?: boolean;
    /** Where new deductions are booked. Stock given back goes to the branch it was taken from. */
    branchId?: string | null;
    createdBy?: string | null;
    /** Shown on the ledger rows that give stock back. */
    reason?: string;
}

export interface SaleStockResult {
    salonId: string | null;
    /** Products whose stock changed. */
    productIds: string[];
}

/**
 * Call it inside the transaction that cancels, refunds, edits or deletes the sale, BEFORE its rows are deleted.
 * It locks the sale row first, so two of these for one sale take turns.
 */
export async function syncSaleStock(client: PoolClient, saleId: string, options: SyncSaleStockOptions = {}): Promise<SaleStockResult> {
    const nothing: SaleStockResult = { salonId: null, productIds: [] };

    const { rows: saleRows } = await client.query(
        // import_batch_id is read through to_jsonb so every sale still saves on a database without that column.
        `SELECT salon_id, invoice_number, status, appointment_id, to_jsonb(sales) ->> 'import_batch_id' AS import_batch_id
           FROM sales WHERE id = $1 FOR UPDATE`,
        [saleId],
    );
    const sale = saleRows[0];
    if (!sale) return nothing; // already deleted: whatever it held was given back by the deletion

    const tag = saleStockTag(saleId);
    // Per product: what this sale has taken so far (deductions minus what was already given back).
    const { rows: ledgerRows } = await client.query(
        `SELECT product_id, -SUM(quantity) AS taken,
                (ARRAY_AGG(branch_id ORDER BY created_at DESC) FILTER (WHERE transaction_type = 'sale'))[1] AS branch_id
           FROM stock_ledger
          WHERE salon_id = $1 AND notes = $2 AND transaction_type IN ('sale', 'return')
          GROUP BY product_id`,
        [sale.salon_id, tag],
    );
    if (options.onlyIfTracked && !ledgerRows.length) return nothing;
    const taken = new Map<string, { quantity: number; branchId: string | null }>(
        ledgerRows.map((r: any) => [r.product_id, { quantity: Number(r.taken), branchId: r.branch_id }]),
    );

    let release = !!options.release || !holdsStock(sale.status);
    let appointmentBranch: string | null = null;
    if (!release && sale.appointment_id) {
        const { rows } = await client.query(`SELECT status, branch_id FROM appointments WHERE id = $1`, [sale.appointment_id]);
        appointmentBranch = rows[0]?.branch_id ?? null;
        release = rows[0]?.status === "cancelled" || rows[0]?.status === "deleted";
    }
    if (release && options.fromCheckout) return nothing;
    const units = release ? new Map<string, number>() : await saleProductUnits(client, saleId);
    const before = release ? undefined : options.unitsBefore;

    const changed: string[] = [];
    let negativeAllowed: boolean | null = null; // looked up only if something would run short
    // Products are locked in a fixed order, so two sales of the same products can't deadlock each other.
    const touched = before ? [...before.keys(), ...units.keys()] : [...taken.keys(), ...units.keys()];
    for (const productId of [...new Set(touched)].sort()) {
        const unitChange = (units.get(productId) ?? 0) - (before?.get(productId) ?? 0);
        if (before && unitChange === 0) continue;
        const { rows: prodRows } = await client.query(
            `SELECT name, COALESCE(amount, 0) AS amount, bottle_size FROM products WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
            [productId, sale.salon_id],
        );
        if (!prodRows.length) continue; // product since removed: no stock to change

        // A sale line counts retail units (bottles); products.amount is in base units (ml/g) when bottle_size is set.
        const bottleSize = Number(prodRows[0].bottle_size) || 0;
        const perUnit = bottleSize > 0 ? bottleSize : 1;
        const already = taken.get(productId)?.quantity ?? 0;
        let more = before
            ? stockQty(Math.max(unitChange * perUnit, -Math.max(0, already))) // give back no more than was taken
            : stockQty((units.get(productId) ?? 0) * perUnit - already);
        // Giving stock up can never take more. Nor can completing or checking out a Bulk Billing Import bill again: it is
        // history, its products left the shelf long ago. Only what a later edit ADDS to it is taken.
        if (release || (sale.import_batch_id && !before)) more = Math.min(0, more);
        if (more === 0) continue;

        // Checked with the product locked, so two sales can't both take the last units.
        const stock = Number(prodRows[0].amount);
        if (more > 0 && more - stock > 0.0005) {
            negativeAllowed ??= await allowsNegativeStock(client, sale.salon_id);
            if (!negativeAllowed) {
                const shortage = { name: prodRows[0].name, needed: billUnits(more, perUnit), available: billUnits(stock, perUnit) };
                if ((options.shortfall ?? "reject") === "reject") throw notEnoughStock([shortage]);
                logger.warn("[SALE-STOCK] not enough stock for a sale already recorded: stock stops at zero, check this bill", { saleId, productId, ...shortage });
                more = stockQty(Math.max(0, stock));
                if (more === 0) continue;
            }
        }

        const balanceAfter = stockQty(Number(prodRows[0].amount) - more);
        const invoice = sale.invoice_number || "Sale";
        await writeStockLedger(client, {
            salonId: sale.salon_id, productId, balanceAfter, notes: tag, createdBy: options.createdBy ?? null,
            ...(more > 0
                // An added item is booked to the branch the sale already took this product from, if it has.
                ? { type: "sale" as const, quantity: -more, branchId: options.branchId ?? taken.get(productId)?.branchId ?? appointmentBranch, reference: invoice }
                : { type: "return" as const, quantity: -more, branchId: taken.get(productId)?.branchId, reference: `Reversal of ${invoice}`, reason: options.reason ?? "Sale changed" }),
        });
        await client.query(`UPDATE products SET amount = $1, updated_at = NOW() WHERE id = $2`, [balanceAfter, productId]);
        changed.push(productId);
    }
    return { salonId: sale.salon_id, productIds: changed };
}

export interface HeldStock {
    product_id: string;
    name: string;
    /** In the units the bill counts: bottles for a bottle product. */
    quantity: number;
}

/** Per product, the base units these appointments' bills currently hold. */
async function heldRows(db: Db, appointmentIds: string[], salonId: string): Promise<any[]> {
    const { rows } = await db.query(
        `WITH bills AS (
             SELECT 'sale_id:' || s.id::text AS tag
               FROM appointments a
               JOIN sales s ON s.id = a.sale_id OR (a.sale_id IS NULL AND s.appointment_id = a.id)
              WHERE a.id = ANY($1::uuid[]) AND a.salon_id = $2
         )
         SELECT p.id AS product_id, p.name, p.bottle_size, -SUM(l.quantity) AS held
           FROM stock_ledger l
           JOIN products p ON p.id = l.product_id
          WHERE l.salon_id = $2 AND l.transaction_type IN ('sale', 'return') AND l.notes IN (SELECT tag FROM bills)
          GROUP BY p.id, p.name, p.bottle_size
         HAVING -SUM(l.quantity) > 0
          ORDER BY p.name`,
        [appointmentIds, salonId],
    );
    return rows;
}

/**
 * The product stock that deleting or cancelling these appointments would give back, for the confirm popups to show.
 * Only this salon's appointments are read.
 */
export async function heldStockForAppointments(db: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }, appointmentIds: string[], salonId: string): Promise<HeldStock[]> {
    const rows = await heldRows(db, appointmentIds, salonId);
    return rows.map((r) => ({ product_id: r.product_id, name: r.name, quantity: stockQty(Number(r.held) / (Number(r.bottle_size) > 0 ? Number(r.bottle_size) : 1)) }));
}

/** After the commit: low-stock alerts for what moved. */
export function notifySaleStock(...results: SaleStockResult[]): void {
    for (const { salonId, productIds } of results) {
        if (salonId && productIds.length) {
            inventoryAlertsService.checkAndNotify(productIds, salonId).catch(() => { /* logged internally, never blocks the caller */ });
        }
    }
}
