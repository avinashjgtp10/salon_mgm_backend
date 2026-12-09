import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import { CreateSupplierPaymentBody, ListSupplierPaymentsFilters, PaymentAllocation, SupplierPayment } from "./inventory.types";
import { hasAllocationTable } from "./payment-allocation";

// Schema (supplier_payments) is NOT self-migrated from here — per project
// policy, schema changes are never auto-run. See
// Migration/add_supplier_payments.sql; run it by hand against each
// environment before using this module.

/** Whether Migration/add_supplier_payment_history.sql has been run. */
async function hasPaymentHistory(db: { query: (sql: string) => Promise<{ rows: any[] }> }): Promise<boolean> {
    const { rows } = await db.query(`SELECT to_regclass('supplier_payment_history') IS NOT NULL AS present`);
    return rows[0]?.present === true;
}

export const supplierPaymentsRepository = {
    async create(
        supplierId: string,
        data: CreateSupplierPaymentBody,
        salonId: string,
        createdBy: string,
        balanceAfter?: number,
        allocations: PaymentAllocation[] = [],
    ): Promise<SupplierPayment> {
        const stored = balanceAfter !== undefined && (await hasPaymentHistory(pool));
        // The payment and the bills it was for are saved together or not at all.
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const { rows } = await client.query(
                `INSERT INTO supplier_payments
                   (salon_id, supplier_id, amount, payment_date, payment_method, note, created_by${stored ? ", balance_after" : ""})
                 VALUES ($1, $2, $3, $4, $5, $6, $7${stored ? ", $8" : ""})
                 RETURNING *`,
                [salonId, supplierId, data.amount, data.payment_date, data.payment_method, data.note ?? null, createdBy,
                    ...(stored ? [balanceAfter] : [])],
            );
            for (const a of allocations) {
                await client.query(
                    `INSERT INTO supplier_payment_allocations (salon_id, payment_id, purchase_id, amount) VALUES ($1, $2, $3, $4)`,
                    [salonId, rows[0].id, a.purchase_id, a.amount],
                );
            }
            await client.query("COMMIT");
            return rows[0];
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async findById(paymentId: string, supplierId: string, salonId: string): Promise<SupplierPayment | null> {
        const { rows } = await pool.query(
            `SELECT * FROM supplier_payments WHERE id = $1 AND supplier_id = $2 AND salon_id = $3`,
            [paymentId, supplierId, salonId],
        );
        return rows[0] ?? null;
    },

    /** Edits (`next`) or deletes (null) a payment, keeping what it was before. All of it, or nothing. */
    async change(previous: any, next: CreateSupplierPaymentBody | null, userId: string): Promise<SupplierPayment | null> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            if (!(await hasPaymentHistory(client))) {
                throw new AppError(409, "Payments can't be edited or deleted until the database is updated (Migration/add_supplier_payment_history.sql).", "PAYMENT_MIGRATION_NEEDED");
            }
            const { rows } = next
                ? await client.query(
                    `UPDATE supplier_payments SET amount = $1, payment_date = $2, payment_method = $3, note = $4,
                            balance_after = balance_after + $5, updated_at = NOW() WHERE id = $6 AND salon_id = $7 RETURNING *`,
                    [next.amount, next.payment_date, next.payment_method, next.note ?? null, Number(previous.amount) - next.amount, previous.id, previous.salon_id],
                )
                : await client.query(`DELETE FROM supplier_payments WHERE id = $1 AND salon_id = $2 RETURNING *`, [previous.id, previous.salon_id]);
            if (!rows.length) throw new AppError(404, "Payment not found", "PAYMENT_NOT_FOUND");
            // A payment made for particular bills can't keep more on them than it now is worth: take the excess back, newest bill first.
            // (Deleting the payment removes its bill rows by itself.) Money no longer on a bill goes back to the supplier's general balance.
            if (next && (await hasAllocationTable(client))) {
                const { rows: held } = await client.query(
                    `SELECT id, amount::float8 AS amount FROM supplier_payment_allocations WHERE payment_id = $1 ORDER BY created_at DESC, id DESC`,
                    [previous.id],
                );
                let excess = Math.round((held.reduce((sum: number, h: any) => sum + h.amount, 0) - next.amount) * 100) / 100;
                for (const h of held) {
                    if (excess <= 0) break;
                    const take = Math.min(excess, h.amount);
                    excess = Math.round((excess - take) * 100) / 100;
                    if (take >= h.amount) await client.query(`DELETE FROM supplier_payment_allocations WHERE id = $1`, [h.id]);
                    else await client.query(`UPDATE supplier_payment_allocations SET amount = amount - $1 WHERE id = $2`, [take, h.id]);
                }
            }
            // Later payments left a balance that included this one: move them by the same difference.
            await client.query(
                `UPDATE supplier_payments SET balance_after = balance_after + $1
                  WHERE supplier_id = $2 AND salon_id = $3 AND created_at > $4 AND balance_after IS NOT NULL`,
                [Number(previous.amount) - (next?.amount ?? 0), previous.supplier_id, previous.salon_id, previous.created_at],
            );
            await client.query(
                `INSERT INTO supplier_payment_history (salon_id, supplier_id, payment_id, action, before, after, changed_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [previous.salon_id, previous.supplier_id, previous.id, next ? "edit" : "delete", JSON.stringify(previous), next ? JSON.stringify(rows[0]) : null, userId],
            );
            await client.query("COMMIT");
            return next ? rows[0] : null;
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async list(
        supplierId: string,
        filters: ListSupplierPaymentsFilters,
        salonId: string,
    ): Promise<{ data: SupplierPayment[]; total: number }> {
        const page = Math.max(1, filters.page ?? 1);
        const limit = Math.min(200, Math.max(1, filters.limit ?? 20));
        const offset = (page - 1) * limit;

        // For one purchase order: only the payments allocated to its bills.
        const ids = filters.purchase_ids ?? [];
        const perOrder = ids.length > 0 && (await hasAllocationTable(pool));
        const scope = perOrder
            ? ` AND id IN (SELECT payment_id FROM supplier_payment_allocations WHERE salon_id = $2 AND purchase_id = ANY($3::uuid[]))`
            : "";
        const scopeArgs = perOrder ? [ids] : [];

        const { rows: countRows } = await pool.query(
            `SELECT COUNT(*) FROM supplier_payments WHERE supplier_id = $1 AND salon_id = $2${scope}`,
            [supplierId, salonId, ...scopeArgs],
        );
        const total = parseInt(countRows[0].count, 10);

        const { rows } = await pool.query(
            `SELECT * FROM supplier_payments
              WHERE supplier_id = $1 AND salon_id = $2${scope}
              ORDER BY payment_date DESC, created_at DESC
              LIMIT $${3 + scopeArgs.length} OFFSET $${4 + scopeArgs.length}`,
            [supplierId, salonId, ...scopeArgs, limit, offset],
        );

        // The balance saved with the payment. Older payments have none: it is worked out from the bills that existed
        // when the payment was made, so bills recorded later don't change history.
        const { rows: past } = await pool.query(
            `SELECT sp.id,
                    (SELECT COALESCE(SUM(p.total_amount), 0) FROM purchases p
                      WHERE p.supplier_id = sp.supplier_id AND p.salon_id = sp.salon_id AND p.created_at <= sp.created_at)::float8 AS billed,
                    SUM(sp.amount) OVER (ORDER BY sp.created_at, sp.id)::float8 AS paid
               FROM supplier_payments sp
              WHERE sp.supplier_id = $1 AND sp.salon_id = $2`,
            [supplierId, salonId],
        );
        const worked = new Map<string, number>(past.map((p: any) => [p.id, Math.max(0, Math.round((p.billed - p.paid) * 100) / 100)]));

        const data = rows.map((row: any) => ({
            ...row,
            running_balance_after: row.balance_after !== null && row.balance_after !== undefined
                ? Math.max(0, Number(row.balance_after))
                : worked.get(row.id) ?? 0,
        }));

        return { data, total };
    },
};
