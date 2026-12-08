import pool from "../../config/database";
import {
    StockLedgerEntry,
    CreateStockLedgerEntryBody,
    CreateStockTransferBody,
    UpdateStockLedgerEntryBody,
    ListStockLedgerFilters,
    StockLedgerSummary,
    STOCK_LEDGER_IN_TYPES,
} from "./stock-ledger.types";
import { inventoryAlertsService } from "./inventory-alerts.service";
import { AppError } from "../../middleware/error.middleware";
import { expiredQuantity } from "./expiry-batches";
import { ledgerReason, stockQty, writeStockLedger } from "./stock-ledger.write";
import { notifySaleStock, SaleStockResult, syncSaleStock } from "./sale-stock";

// Shared SELECT list + joins so list/findById/getTimeline all project the
// same shape — product name/category for display, created_by resolved to a
// human name the same way product-audit resolves auditor_name.
const SELECT_WITH_JOINS = `
    SELECT sl.*,
           p.name AS product_name,
           -- The unit saved with the entry (Migration/add_stock_ledger_unit.sql), so it doesn't change if the product's
           -- unit is changed later. Entries from before that fall back to the product's unit.
           COALESCE(to_jsonb(sl)->>'unit', p.measure_unit) AS measure_unit,
           p.bottle_size AS bottle_size,
           sc.name AS category,
           sup.name AS supplier_name,
           br.name AS branch_name,
           sbr.name AS source_branch_name,
           dbr.name AS destination_branch_name,
           NULLIF(TRIM(CONCAT(u.first_name, ' ', COALESCE(u.last_name, ''))), '') AS created_by_name
    FROM stock_ledger sl
    JOIN products p ON p.id = sl.product_id
    LEFT JOIN service_categories sc ON sc.id = p.category_id
    LEFT JOIN suppliers sup ON sup.id = sl.supplier_id
    LEFT JOIN users u ON u.id = sl.created_by
    LEFT JOIN branches br ON br.id = sl.branch_id
    LEFT JOIN branches sbr ON sbr.id = sl.source_branch_id
    LEFT JOIN branches dbr ON dbr.id = sl.destination_branch_id`;

/**
 * One filter, any number of selected values (comma separated, or a list): a row matches if it has one of them.
 * `column` is written in this file, never taken from a request. Returns the next parameter number.
 */
export function anyOf(conditions: string[], values: unknown[], idx: number, column: string, selected: unknown): number {
    const list = ([] as unknown[]).concat(selected ?? []).flatMap((v) => String(v).split(",")).map((v) => v.trim()).filter(Boolean);
    if (!list.length) return idx;
    conditions.push(`${column} = ANY($${idx}::text[])`);
    values.push(list);
    return idx + 1;
}

export const stockLedgerRepository = {
    async findById(id: string, salonId: string): Promise<StockLedgerEntry | null> {
        const { rows } = await pool.query(
            `${SELECT_WITH_JOINS} WHERE sl.id = $1 AND sl.salon_id = $2`,
            [id, salonId]
        );
        return rows[0] || null;
    },

    async list(filters: ListStockLedgerFilters, salonId: string): Promise<{ data: StockLedgerEntry[]; total: number }> {
        const conditions: string[] = [`sl.salon_id = $1`];
        const values: unknown[] = [salonId];
        let idx = 2;

        idx = anyOf(conditions, values, idx, "sl.branch_id::text", filters.branch_id);
        if (filters.product_id) { conditions.push(`sl.product_id = $${idx++}`); values.push(filters.product_id); }
        idx = anyOf(conditions, values, idx, "p.category_id::text", filters.category_id);
        idx = anyOf(conditions, values, idx, "sl.transaction_type::text", filters.transaction_type);
        idx = anyOf(conditions, values, idx, "sl.created_by::text", filters.staff_id);
        if (filters.search) { conditions.push(`p.name ILIKE $${idx++}`); values.push(`%${filters.search}%`); }
        if (filters.from_date) { conditions.push(`sl.created_at >= $${idx++}`); values.push(filters.from_date); }
        // to_date is a bare "YYYY-MM-DD" from the date-range filter, which
        // Postgres casts to midnight of that day — a plain `<=` against that
        // would exclude every row created later that same day. Comparing
        // against the *next* day's midnight instead makes the end date
        // inclusive of its full 24 hours.
        if (filters.to_date) { conditions.push(`sl.created_at < ($${idx++}::date + INTERVAL '1 day')`); values.push(filters.to_date); }

        const where = `WHERE ${conditions.join(" AND ")}`;
        const page = filters.page ?? 1;
        const limit = filters.limit ?? 25;
        const offset = (page - 1) * limit;

        const { rows: countRows } = await pool.query(
            `SELECT COUNT(*) FROM stock_ledger sl
             JOIN products p ON p.id = sl.product_id
             ${where}`,
            values
        );
        const total = parseInt(countRows[0].count, 10);

        const { rows } = await pool.query(
            `${SELECT_WITH_JOINS}
             ${where}
             ORDER BY sl.created_at DESC
             LIMIT $${idx++} OFFSET $${idx++}`,
            [...values, limit, offset]
        );

        return { data: rows, total };
    },

    // Full movement history for one product, oldest constraints untouched —
    // powers the Stock Movement Timeline shown when opening a product.
    async getTimelineForProduct(productId: string, salonId: string): Promise<StockLedgerEntry[]> {
        const { rows } = await pool.query(
            `${SELECT_WITH_JOINS}
             WHERE sl.product_id = $1 AND sl.salon_id = $2
             ORDER BY sl.created_at DESC`,
            [productId, salonId]
        );
        return rows;
    },

    async getSummary(filters: ListStockLedgerFilters, salonId: string): Promise<StockLedgerSummary> {
        const conditions: string[] = [`sl.salon_id = $1`];
        const values: unknown[] = [salonId];
        let idx = 2;

        idx = anyOf(conditions, values, idx, "sl.branch_id::text", filters.branch_id);
        if (filters.product_id) { conditions.push(`sl.product_id = $${idx++}`); values.push(filters.product_id); }
        idx = anyOf(conditions, values, idx, "p.category_id::text", filters.category_id);
        idx = anyOf(conditions, values, idx, "sl.transaction_type::text", filters.transaction_type);
        idx = anyOf(conditions, values, idx, "sl.created_by::text", filters.staff_id);
        if (filters.search) { conditions.push(`p.name ILIKE $${idx++}`); values.push(`%${filters.search}%`); }
        if (filters.from_date) { conditions.push(`sl.created_at >= $${idx++}`); values.push(filters.from_date); }
        if (filters.to_date) { conditions.push(`sl.created_at < ($${idx++}::date + INTERVAL '1 day')`); values.push(filters.to_date); }

        const where = `WHERE ${conditions.join(" AND ")}`;
        const inTypesList = STOCK_LEDGER_IN_TYPES.map((t) => `'${t}'`).join(", ");

        const { rows } = await pool.query(
            `SELECT
                COUNT(DISTINCT sl.product_id) AS total_products,
                COALESCE(SUM(sl.quantity), 0) AS total_stock,
                COALESCE(SUM(sl.quantity) FILTER (WHERE sl.transaction_type IN (${inTypesList})), 0) AS stock_in,
                COALESCE(ABS(SUM(sl.quantity) FILTER (WHERE sl.transaction_type NOT IN (${inTypesList}))), 0) AS stock_out
             FROM stock_ledger sl
             JOIN products p ON p.id = sl.product_id
             ${where}`,
            values
        );

        const { rows: units } = await pool.query(
            `SELECT p.measure_unit AS unit,
                    COALESCE(SUM(sl.quantity), 0) AS total,
                    COALESCE(SUM(sl.quantity) FILTER (WHERE sl.transaction_type IN (${inTypesList})), 0) AS stock_in,
                    COALESCE(ABS(SUM(sl.quantity) FILTER (WHERE sl.transaction_type NOT IN (${inTypesList}))), 0) AS stock_out
               FROM stock_ledger sl
               JOIN products p ON p.id = sl.product_id
               ${where}
              GROUP BY p.measure_unit
              ORDER BY p.measure_unit`,
            values
        );

        const row = rows[0];
        return {
            by_unit: units.map((u: any) => ({ unit: u.unit, total: Number(u.total) || 0, in: Number(u.stock_in) || 0, out: Number(u.stock_out) || 0 })),
            total_products: parseInt(row.total_products, 10) || 0,
            total_stock: parseFloat(row.total_stock) || 0,
            stock_in: parseFloat(row.stock_in) || 0,
            stock_out: parseFloat(row.stock_out) || 0,
        };
    },

    // Locks the product row so a concurrent write can't read a stale balance
    // between this SELECT and the INSERT below — same pattern as
    // consumableUsageRepository.create in inventory.repository.ts.
    async create(data: CreateStockLedgerEntryBody, createdBy: string, salonId: string): Promise<StockLedgerEntry> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            const { rows: prodRows } = await client.query(
                `SELECT id, COALESCE(amount, 0) AS amount FROM products
                 WHERE id = $1 AND salon_id = $2
                 FOR UPDATE`,
                [data.product_id, salonId]
            );
            if (!prodRows.length) throw new Error("Product not found in this salon");

            // The product lock above makes two copies of one request take turns, so the second finds the first's entry.
            const keyed = !!data.request_id && (await client.query(
                `SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('stock_ledger') AND attname = 'request_id' AND NOT attisdropped`,
            )).rows.length > 0;
            if (keyed) {
                const { rows: saved } = await client.query(
                    `SELECT id, product_id, transaction_type, quantity FROM stock_ledger WHERE salon_id = $1 AND request_id = $2`,
                    [salonId, data.request_id],
                );
                if (saved.length) {
                    const same = saved[0].product_id === data.product_id && saved[0].transaction_type === data.transaction_type
                        && Math.abs(Math.abs(Number(saved[0].quantity)) - Math.abs(data.quantity)) < 0.0005;
                    if (!same) throw new AppError(409, "This row was already saved with different details. Check the Stock Ledger before saving again.", "REQUEST_ID_REUSED");
                    await client.query("COMMIT");
                    return (await this.findById(saved[0].id, salonId)) as StockLedgerEntry;
                }
            }

            const isInType = STOCK_LEDGER_IN_TYPES.includes(data.transaction_type);
            const signedQty = isInType ? Math.abs(data.quantity) : -Math.abs(data.quantity);
            const currentAmount = parseFloat(prodRows[0].amount);
            const balanceAfter = currentAmount + signedQty;

            // Server-side backstop for the frontend's own "can't exceed
            // current stock" check on Stock Adjustment — enforced here (inside
            // the same FOR UPDATE lock) rather than only client-side, so a
            // stale current-stock read or a direct API call can't drive stock
            // negative.
            if (!isInType && balanceAfter < 0) {
                throw new Error("Quantity exceeds current stock");
            }

            const { rows } = await client.query(
                `INSERT INTO stock_ledger (
                    salon_id, branch_id, product_id, transaction_type,
                    reference, quantity, unit_cost, balance_after, reason, notes, created_by, supplier_id
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
                 RETURNING *`,
                [
                    salonId, data.branch_id, data.product_id, data.transaction_type,
                    data.reference ?? null, signedQty, data.unit_cost ?? null,
                    balanceAfter, ledgerReason(data.transaction_type, data.reason), data.notes ?? null, createdBy, data.supplier_id ?? null,
                ]
            );

            if (keyed) await client.query(`UPDATE stock_ledger SET request_id = $1 WHERE id = $2`, [data.request_id, rows[0].id]);

            await client.query(
                `UPDATE products SET amount = $1, updated_at = NOW() WHERE id = $2`,
                [balanceAfter, data.product_id]
            );

            await client.query("COMMIT");

            inventoryAlertsService
                .checkAndNotify([data.product_id], salonId)
                .catch(() => { /* logged internally, never blocks the caller */ });

            const created = await this.findById(rows[0].id, salonId);
            return created as StockLedgerEntry;
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    // Branch-to-branch transfer inside one salon: a transfer_out row at the source and a transfer_in row at the
    // destination, saved together or not at all. products.amount is one total for the whole salon, so it ends where it
    // started: the stock changes branch, it doesn't leave the salon.
    // `transfer_id` is saved as transfer_group_id on both rows. A repeat of the same request (double click, retry after
    // a lost reply) finds those rows and moves nothing.
    async createTransfer(data: CreateStockTransferBody, createdBy: string, salonId: string): Promise<{
        transfer_group_id: string; out: StockLedgerEntry | null; in: StockLedgerEntry | null; already_applied: boolean;
    }> {
        const transferId = data.transfer_id.toLowerCase();
        const productId = data.product_id.toLowerCase();
        const sourceId = data.source_branch_id.toLowerCase();
        const destinationId = data.destination_branch_id.toLowerCase();
        const quantity = stockQty(data.quantity);
        if (sourceId === destinationId) throw new AppError(400, "Source and destination branch must be different", "VALIDATION_ERROR");
        if (!(quantity > 0)) throw new AppError(400, "quantity must be at least 0.001", "VALIDATION_ERROR");

        const findRows = (db: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }) => db.query(
            `SELECT id, salon_id, product_id, transaction_type, quantity, source_branch_id, destination_branch_id
               FROM stock_ledger WHERE transfer_group_id = $1`,
            [transferId],
        ).then((r) => r.rows);

        const client = await pool.connect();
        let alreadyApplied = false;
        let rows: any[];
        try {
            await client.query("BEGIN");
            // Two requests with the same transfer_id take turns here, so the second one sees what the first saved.
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`stock-transfer:${transferId}`]);

            rows = await findRows(client);
            if (rows.length) {
                const sameTransfer = rows.every((r) =>
                    r.salon_id === salonId && r.product_id === productId
                    && r.source_branch_id === sourceId && r.destination_branch_id === destinationId
                    && Math.abs(Number(r.quantity)) === quantity);
                if (!sameTransfer) {
                    throw new AppError(409, "This transfer was already saved with different details. Close the form and check the Stock Ledger.", "TRANSFER_ID_REUSED");
                }
                alreadyApplied = true;
            } else {
                // Both branches must belong to the signed-in salon (salonId comes from the token, never from the request).
                const { rows: branches } = await client.query(
                    `SELECT id, is_active FROM branches WHERE id = ANY($1::uuid[]) AND salon_id = $2 FOR SHARE`,
                    [[sourceId, destinationId], salonId],
                );
                for (const [label, id] of [["Source", sourceId], ["Destination", destinationId]]) {
                    const branch = branches.find((b: any) => b.id === id);
                    if (!branch) throw new AppError(404, `${label} branch not found in this salon`, "BRANCH_NOT_FOUND");
                    if (branch.is_active !== true) throw new AppError(400, `${label} branch is not active`, "BRANCH_INACTIVE");
                }

                // Locked, so a sale or another transfer of this product waits until this one is saved.
                const { rows: prodRows } = await client.query(
                    `SELECT COALESCE(amount, 0) AS amount FROM products WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
                    [productId, salonId],
                );
                if (!prodRows.length) throw new AppError(404, "Product not found", "PRODUCT_NOT_FOUND");
                const stock = Number(prodRows[0].amount);
                if (quantity > stock) throw new AppError(400, "Quantity exceeds current stock", "QUANTITY_EXCEEDS_STOCK");

                const row = {
                    salonId, productId, createdBy, reason: data.reason?.trim() || null, notes: data.notes?.trim() || null,
                    transfer: { groupId: transferId, sourceBranchId: sourceId, destinationBranchId: destinationId },
                };
                await writeStockLedger(client, { ...row, type: "transfer_out", branchId: sourceId, quantity: -quantity, balanceAfter: stockQty(stock - quantity) });
                await writeStockLedger(client, { ...row, type: "transfer_in", branchId: destinationId, quantity, balanceAfter: stock });
                rows = await findRows(client);
            }
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }

        const leg = async (type: string) => {
            const row = rows.find((r) => r.transaction_type === type);
            return row ? this.findById(row.id, salonId) : null;
        };
        const [out, inEntry] = await Promise.all([leg("transfer_out"), leg("transfer_in")]);
        return { transfer_group_id: transferId, out, in: inEntry, already_applied: alreadyApplied };
    },

    async update(id: string, data: UpdateStockLedgerEntryBody, salonId: string): Promise<StockLedgerEntry | null> {
        const sets: string[] = [];
        const values: unknown[] = [];
        let idx = 1;

        if (data.reference !== undefined) { sets.push(`reference = $${idx++}`); values.push(data.reference); }
        if (data.reason !== undefined) { sets.push(`reason = $${idx++}`); values.push(data.reason); }
        if (data.notes !== undefined) { sets.push(`notes = $${idx++}`); values.push(data.notes); }
        if (data.supplier_id !== undefined) { sets.push(`supplier_id = $${idx++}`); values.push(data.supplier_id || null); }
        if (sets.length === 0) return this.findById(id, salonId);

        // A sale's rows are found by their notes when its stock is given back, so those can't be rewritten.
        if (data.notes !== undefined) {
            const { rows: current } = await pool.query(`SELECT notes FROM stock_ledger WHERE id = $1 AND salon_id = $2`, [id, salonId]);
            if (String(current[0]?.notes ?? "").startsWith("sale_id:")) throw new AppError(409, "The notes of a sale's stock entry can't be changed", "LEDGER_ENTRY_LOCKED");
        }

        sets.push(`updated_at = NOW()`);
        values.push(id, salonId);

        const { rows } = await pool.query(
            `UPDATE stock_ledger SET ${sets.join(", ")}
             WHERE id = $${idx++} AND salon_id = $${idx++}
             RETURNING id`,
            values
        );
        if (!rows.length) return null;
        return this.findById(id, salonId);
    },

    // Takes the stock of a completed sale's retail product lines — see stockLedgerService.deductForSale for the
    // fire-and-forget call sites (every checkout path). Safe to call again: only the difference between what the sale
    // should hold and what it already took is applied (see sale-stock.ts). It reads the sale under its lock, so a
    // checkout that finishes late can't take stock for a sale that was deleted, cancelled or refunded meanwhile.
    async deductForSale(
        params: { salonId: string; branchId: string; saleId: string },
        createdBy: string | null,
    ): Promise<void> {
        const client = await pool.connect();
        let result: SaleStockResult;
        try {
            await client.query("BEGIN");
            result = await syncSaleStock(client, params.saleId, { fromCheckout: true, branchId: params.branchId, createdBy, reason: "Bill changed" });
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
        notifySaleStock(result);
    },

    // Retail products holding stock that has at least one passed expiry date: a purchased batch's, or the product's own
    // (which dates its opening stock). Only candidates: how much has really expired is worked out per batch below.
    async findProductsWithExpiredBatches(): Promise<{ id: string; salon_id: string }[]> {
        const { rows } = await pool.query(
            `SELECT p.id, p.salon_id
               FROM products p
              WHERE COALESCE(p.product_type, 'retail') IN ('retail', 'both')
                AND COALESCE(p.is_active, TRUE) = TRUE
                AND COALESCE(p.amount, 0) > 0
                AND (p.expiry_date < CURRENT_DATE
                     OR EXISTS (SELECT 1 FROM purchase_items pi WHERE pi.product_id = p.id AND pi.expiry_date < CURRENT_DATE))`,
        );
        return rows;
    },

    // Removes only what has expired of one product: never "everything because a date passed" (see expiry-batches.ts).
    // Everything is read after the product row is locked, so a sale or delivery happening now is counted, not overwritten.
    // Safe to run again: what has been written off is in the ledger and is not removed twice.
    async writeOffExpiredStock(params: { salonId: string; productId: string }): Promise<{ written: number; unverified: string[] }> {
        const { salonId, productId } = params;
        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            const { rows: prodRows } = await client.query(
                `SELECT COALESCE(amount, 0) AS amount, (expiry_date < CURRENT_DATE) AS own_date_passed FROM products
                  WHERE id = $1 AND salon_id = $2
                  FOR UPDATE`,
                [productId, salonId],
            );
            const stock = prodRows.length ? Number(prodRows[0].amount) : 0;
            if (!(stock > 0)) { await client.query("ROLLBACK"); return { written: 0, unverified: [] }; }

            // Per purchase: how much of this product it brought, and how much of that has a passed expiry date.
            const { rows: batchRows } = await client.query(
                `SELECT pu.purchase_number, SUM(pi.quantity) AS units,
                        COALESCE(SUM(pi.quantity) FILTER (WHERE pi.expiry_date < CURRENT_DATE), 0) AS expired_units
                   FROM purchase_items pi
                   JOIN purchases pu ON pu.id = pi.purchase_id
                  WHERE pi.product_id = $1 AND pu.salon_id = $2
                  GROUP BY pu.purchase_number`,
                [productId, salonId],
            );
            const purchases = new Map<string, number>(
                batchRows.filter((b: any) => Number(b.expired_units) > 0 && Number(b.units) > 0)
                    .map((b: any) => [b.purchase_number as string, Number(b.expired_units) / Number(b.units)]),
            );

            const { rows: ledger } = await client.query(
                `SELECT transaction_type, quantity, balance_after, reference, transfer_group_id, created_at::text AS created_at FROM stock_ledger
                  WHERE product_id = $1 AND salon_id = $2
                  ORDER BY created_at ASC, id ASC`,
                [productId, salonId],
            );
            const result = expiredQuantity(
                stock,
                ledger.map((r: any) => ({ type: r.transaction_type, quantity: Number(r.quantity), balanceAfter: Number(r.balance_after), reference: r.reference, createdAt: r.created_at, transferGroupId: r.transfer_group_id })),
                { purchases, openingStock: prodRows[0].own_date_passed === true },
            );
            // Expired purchases the ledger never saw arrive (older records, or bills that added no stock): left for a person.
            const received = new Set(ledger.filter((r: any) => r.transaction_type === "purchase").map((r: any) => r.reference));
            const unverified = [...purchases.keys()].filter((ref) => !received.has(ref));
            if (!(result.writeOff > 0)) { await client.query("ROLLBACK"); return { written: 0, unverified }; }

            const balanceAfter = stockQty(stock - result.writeOff);
            await writeStockLedger(client, {
                salonId, productId, type: "expired", quantity: -result.writeOff, balanceAfter,
                reference: "Auto write-off (expired batches)", reason: "Expired", notes: `Expired batches: ${result.batches.join(", ")}`,
            });
            await client.query(`UPDATE products SET amount = $1, updated_at = NOW() WHERE id = $2`, [balanceAfter, productId]);

            await client.query("COMMIT");
            inventoryAlertsService
                .checkAndNotify([productId], salonId)
                .catch(() => { /* logged internally, never blocks the caller */ });
            return { written: result.writeOff, unverified };
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },
};
