import { stockQty, writeStockLedger } from "./stock-ledger.write";
import { allowsNegativeStock } from "./sale-stock";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import {
    ProductAudit, ProductAuditWithDetail, ProductAuditListRow,
    ProductAuditItem,
    CreateProductAuditBody, ListProductAuditsFilters, ProductAuditStatus,
} from "./product-audit.types";
import { inventoryAlertsService } from "./inventory-alerts.service";

// Schema (product_audits, product_audit_items, product_audit_history) is NOT
// self-migrated from here — per project policy, schema changes are never
// auto-run. See Migration/create_product_audits_tables.sql; run it by hand
// against each environment before using this module.

// The auditor / reviewer name is the chosen STAFF member's name when one was recorded (that works for staff
// with no login account), else the login user's name (audits made before auditor_staff_id existed).
const PERSON_NAME = (staffAlias: string, userAlias: string) =>
  `COALESCE(NULLIF(TRIM(CONCAT(${staffAlias}.first_name, ' ', COALESCE(${staffAlias}.last_name, ''))), ''),
            NULLIF(TRIM(CONCAT(${userAlias}.first_name, ' ', COALESCE(${userAlias}.last_name, ''))), ''))`;

const AUDIT_SELECT = `
  SELECT pa.*,
         ${PERSON_NAME("asx", "au")} AS auditor_name,
         ${PERSON_NAME("rsx", "ru")} AS reviewer_name
    FROM product_audits pa
    LEFT JOIN users au ON au.id = pa.auditor_id
    LEFT JOIN users ru ON ru.id = pa.reviewer_id
    LEFT JOIN staff asx ON asx.id = pa.auditor_staff_id
    LEFT JOIN staff rsx ON rsx.id = pa.reviewer_staff_id`;

// product_audit_items only stores product_id — name/sku/category are always
// resolved live via this join (never denormalized onto the row), so a later
// rename in the catalog is reflected instead of frozen at add-time.
const ITEM_SELECT = `
  SELECT pai.*, p.name AS product_name, p.sku, p.measure_unit, sc.name AS category
    FROM product_audit_items pai
    JOIN products p ON p.id = pai.product_id
    LEFT JOIN service_categories sc ON sc.id = p.category_id
   WHERE pai.audit_id = $1
   ORDER BY pai.created_at ASC`;

const HISTORY_SELECT = `
  SELECT pah.*,
         NULLIF(TRIM(CONCAT(u.first_name, ' ', COALESCE(u.last_name, ''))), '') AS actor_name
    FROM product_audit_history pah
    LEFT JOIN users u ON u.id = pah.actor_id
   WHERE pah.audit_id = $1
   ORDER BY pah.created_at ASC`;

// Whole bottles/packs from base units — same convention as
// product-inventory.repository.ts's STOCK_IN_PACKS, so an audit's System Qty
// column matches what Product Inventory shows as "Available".
const STOCK_IN_PACKS = `
  CASE WHEN COALESCE(p.bottle_size, 0) > 0
       THEN COALESCE(p.amount, 0) / p.bottle_size
       ELSE COALESCE(p.amount, 0) END`;

export interface CountUpdate {
    itemId: string;
    physicalQty: number | null;
    reason: string | null;
    /** How long ago the number was typed. Left out = now (or, if the number is unchanged, the count already saved). */
    countedAgoMs?: number;
}

const packSize = (bottleSize: unknown): number => (Number(bottleSize) > 0 ? Number(bottleSize) : 1);

/** Whether Migration/add_audit_count_snapshot.sql has been run. */
async function tracksCountSnapshot(db: { query: (sql: string) => Promise<{ rows: any[] }> }): Promise<boolean> {
    const { rows } = await db.query(`SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('product_audit_items') AND attname = 'count_stock_base' AND NOT attisdropped`);
    return rows.length > 0;
}

export const productAuditRepository = {
    /** True when userId is a user_id on an active staff row (or the salon
     *  owner/admin account itself) for this salon — used to validate a
     *  caller-supplied auditor_id actually belongs to this salon before
     *  trusting it, the same way product_id/category_id are checked
     *  elsewhere in this module. */
    async isSalonMember(userId: string, salonId: string): Promise<boolean> {
        const { rows } = await pool.query(
            `SELECT 1 FROM staff WHERE user_id = $1 AND salon_id = $2
             UNION SELECT 1 FROM salons WHERE id = $2 AND owner_id = $1
             LIMIT 1`,
            [userId, salonId],
        );
        return rows.length > 0;
    },

    /** A staff row of this salon (any role, with or without a login) — for picking an auditor / reviewer. */
    async findStaff(staffId: string, salonId: string): Promise<{ id: string; user_id: string | null; is_active: boolean } | null> {
        const { rows } = await pool.query(
            `SELECT id, user_id, is_active FROM staff WHERE id = $1 AND salon_id = $2`,
            [staffId, salonId],
        );
        return rows[0] ?? null;
    },

    /** The staff row belonging to a login user, if they have one (the salon owner may not). */
    async staffIdForUser(userId: string, salonId: string): Promise<string | null> {
        const { rows } = await pool.query(
            `SELECT id FROM staff WHERE user_id = $1 AND salon_id = $2 LIMIT 1`,
            [userId, salonId],
        );
        return rows[0]?.id ?? null;
    },

    async create(data: CreateProductAuditBody, salonId: string, auditorId: string, auditorStaffId: string | null = null): Promise<ProductAudit> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const { rows } = await client.query(
                `INSERT INTO product_audits (salon_id, branch_id, name, notes, auditor_id, auditor_staff_id)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING *`,
                [salonId, data.branch_id, data.name, data.notes ?? null, auditorId, auditorStaffId],
            );
            const audit = rows[0];
            await client.query(
                `INSERT INTO product_audit_history (audit_id, actor_id, action)
                 VALUES ($1, $2, 'Audit created')`,
                [audit.id, auditorId],
            );
            await client.query("COMMIT");
            return audit;
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async list(filters: ListProductAuditsFilters, salonId: string): Promise<{ data: ProductAuditListRow[]; total: number }> {
        const conditions: string[] = [`pa.salon_id = $1`];
        const values: unknown[] = [salonId];
        let idx = 2;

        if (filters.branch_id) { conditions.push(`pa.branch_id = $${idx++}`); values.push(filters.branch_id); }
        if (filters.status) { conditions.push(`pa.status = $${idx++}`); values.push(filters.status); }
        if (filters.search) {
            conditions.push(`pa.name ILIKE $${idx++}`);
            values.push(`%${filters.search}%`);
        }

        const where = `WHERE ${conditions.join(" AND ")}`;
        const page = Math.max(1, filters.page ?? 1);
        const limit = Math.min(200, Math.max(1, filters.limit ?? 20));
        const offset = (page - 1) * limit;

        const { rows: countRows } = await pool.query(
            `SELECT COUNT(*) FROM product_audits pa ${where}`, values,
        );
        const total = parseInt(countRows[0].count, 10);

        const { rows } = await pool.query(
            `SELECT pa.*,
                    ${PERSON_NAME("asx", "au")} AS auditor_name,
                    ${PERSON_NAME("rsx", "ru")} AS reviewer_name,
                    (SELECT COUNT(*) FROM product_audit_items pai WHERE pai.audit_id = pa.id)::int AS item_count,
                    (SELECT COUNT(*) FROM product_audit_items pai
                       WHERE pai.audit_id = pa.id
                         AND pai.physical_qty IS NOT NULL
                         AND pai.physical_qty <> pai.system_qty)::int AS diff_count
               FROM product_audits pa
               LEFT JOIN users au ON au.id = pa.auditor_id
               LEFT JOIN users ru ON ru.id = pa.reviewer_id
               LEFT JOIN staff asx ON asx.id = pa.auditor_staff_id
               LEFT JOIN staff rsx ON rsx.id = pa.reviewer_staff_id
               ${where}
              ORDER BY pa.updated_at DESC
              LIMIT $${idx++} OFFSET $${idx++}`,
            [...values, limit, offset],
        );

        return { data: rows, total };
    },

    async getById(id: string, salonId: string): Promise<ProductAuditWithDetail | null> {
        const { rows: auditRows } = await pool.query(
            `${AUDIT_SELECT} WHERE pa.id = $1 AND pa.salon_id = $2`,
            [id, salonId],
        );
        if (!auditRows.length) return null;

        const { rows: itemRows } = await pool.query(ITEM_SELECT, [id]);
        const { rows: historyRows } = await pool.query(HISTORY_SELECT, [id]);

        return { ...auditRows[0], items: itemRows, history: historyRows };
    },

    /** Raw status/salon check without the joins — used by service-layer guards. */
    async findStatus(id: string, salonId: string): Promise<{ id: string; status: ProductAuditStatus } | null> {
        const { rows } = await pool.query(
            `SELECT id, status FROM product_audits WHERE id = $1 AND salon_id = $2`,
            [id, salonId],
        );
        return rows[0] || null;
    },

    async addItems(auditId: string, productIds: string[], salonId: string): Promise<ProductAuditItem[]> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            const { rows: prodRows } = await client.query(
                `SELECT p.id, p.name, p.sku, p.measure_unit, sc.name AS category, (${STOCK_IN_PACKS})::float8 AS system_qty
                   FROM products p
                   LEFT JOIN service_categories sc ON sc.id = p.category_id
                  WHERE p.id = ANY($1::uuid[]) AND p.salon_id = $2`,
                [productIds, salonId],
            );
            if (prodRows.length !== productIds.length) {
                throw new Error("One or more products not found in this salon");
            }

            const inserted: ProductAuditItem[] = [];
            for (const p of prodRows) {
                const { rows } = await client.query(
                    `INSERT INTO product_audit_items (audit_id, product_id, system_qty)
                     VALUES ($1, $2, $3)
                     ON CONFLICT (audit_id, product_id) DO NOTHING
                     RETURNING *`,
                    [auditId, p.id, p.system_qty],
                );
                if (rows[0]) {
                    inserted.push({ ...rows[0], product_name: p.name, sku: p.sku, category: p.category, measure_unit: p.measure_unit });
                }
            }

            await client.query("COMMIT");
            return inserted;
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async removeItem(auditId: string, itemId: string): Promise<void> {
        await pool.query(
            `DELETE FROM product_audit_items WHERE id = $1 AND audit_id = $2`,
            [itemId, auditId],
        );
    },

    /**
     * Saves counted quantities, one transaction for the whole batch. With each count it keeps the stock as it was WHEN
     * COUNTED (`count_stock_base`, and `system_qty` in packs), so that approval can apply just the difference found.
     * The screen sends its counts later (at Submit), so it says how long ago each was typed (`countedAgoMs`, a duration:
     * the computer's clock doesn't matter). The stock then is today's stock less what the ledger recorded since.
     */
    async saveCounts(auditId: string, salonId: string, updates: CountUpdate[]): Promise<void> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            // The audit is locked, so counts can't change under an approval.
            const { rows: audits } = await client.query(`SELECT status FROM product_audits WHERE id = $1 AND salon_id = $2 FOR UPDATE`, [auditId, salonId]);
            if (!audits.length) throw new AppError(404, "Audit not found", "AUDIT_NOT_FOUND");
            if (audits[0].status !== "in_progress" && audits[0].status !== "rejected") {
                throw new AppError(409, `Counts can't be changed on an audit that is ${audits[0].status}`, "AUDIT_NOT_EDITABLE");
            }
            const tracked = await tracksCountSnapshot(client);

            const { rows: items } = await client.query(
                `SELECT pai.*, p.name AS product_name, p.bottle_size FROM product_audit_items pai JOIN products p ON p.id = pai.product_id
                  WHERE pai.audit_id = $1 AND pai.id = ANY($2::uuid[]) ORDER BY pai.product_id`,
                [auditId, updates.map((u) => u.itemId)],
            );
            const byId = new Map(updates.map((u) => [u.itemId, u]));
            if (items.length !== byId.size) throw new AppError(404, "Audit item not found", "AUDIT_ITEM_NOT_FOUND");

            const noReason: string[] = [];
            for (const item of items) {
                const update = byId.get(item.id)!;
                let systemQty = Number(item.system_qty);
                // A new snapshot when the count is new: a different number, typed again, or none kept yet.
                const unchanged = item.physical_qty !== null && Number(item.physical_qty) === update.physicalQty;
                const takeSnapshot = tracked && update.physicalQty !== null && (!unchanged || update.countedAgoMs !== undefined || item.count_stock_base === null);
                let snapshot: { stock: number; countedAt: string } | null = null;
                if (takeSnapshot) {
                    // Locked, so no sale or purchase lands between reading the stock and the ledger.
                    const { rows: product } = await client.query(`SELECT COALESCE(amount, 0) AS amount FROM products WHERE id = $1 AND salon_id = $2 FOR UPDATE`, [item.product_id, salonId]);
                    // Never earlier than the product was added to the audit, never in the future.
                    const { rows: at } = await client.query(
                        `SELECT GREATEST(created_at, LEAST(clock_timestamp(), clock_timestamp() - ($2::numeric * INTERVAL '1 millisecond')))::text AS counted_at
                           FROM product_audit_items WHERE id = $1`,
                        [item.id, Math.max(0, update.countedAgoMs ?? 0)],
                    );
                    const { rows: since } = await client.query(
                        `SELECT COALESCE(SUM(quantity), 0) AS moved FROM stock_ledger WHERE salon_id = $1 AND product_id = $2 AND created_at > $3::timestamptz`,
                        [salonId, item.product_id, at[0].counted_at],
                    );
                    snapshot = { stock: stockQty(Number(product[0]?.amount ?? 0) - Number(since[0].moved)), countedAt: at[0].counted_at };
                    systemQty = stockQty(snapshot.stock / packSize(item.bottle_size));
                }

                if (update.physicalQty !== null && update.physicalQty !== systemQty && !update.reason) {
                    noReason.push(`"${item.product_name}" (stock was ${systemQty} when counted, you counted ${update.physicalQty})`);
                }

                await client.query(`UPDATE product_audit_items SET physical_qty = $1, reason = $2, updated_at = NOW() WHERE id = $3`, [update.physicalQty, update.reason, item.id]);
                if (snapshot) {
                    await client.query(`UPDATE product_audit_items SET system_qty = $1, count_stock_base = $2, counted_at = $3::timestamptz WHERE id = $4`, [systemQty, snapshot.stock, snapshot.countedAt, item.id]);
                } else if (tracked && update.physicalQty === null) {
                    await client.query(`UPDATE product_audit_items SET count_stock_base = NULL, counted_at = NULL WHERE id = $1`, [item.id]);
                }
            }
            // Reason required whenever the count differs. Nothing in the batch is saved without it.
            if (noReason.length) throw new AppError(400, `Reason is required for: ${noReason.join("; ")}`, "REASON_REQUIRED");
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    /** Counted products with no count-time stock (counted before the migration): they must be counted again. */
    async countedWithoutSnapshot(auditId: string): Promise<string[]> {
        if (!(await tracksCountSnapshot(pool))) return [];
        const { rows } = await pool.query(
            `SELECT p.name FROM product_audit_items pai JOIN products p ON p.id = pai.product_id
              WHERE pai.audit_id = $1 AND pai.physical_qty IS NOT NULL AND pai.count_stock_base IS NULL`,
            [auditId],
        );
        return rows.map((r: any) => r.name);
    },

    async countMissingReasons(auditId: string): Promise<number> {
        const { rows } = await pool.query(
            `SELECT COUNT(*) FROM product_audit_items
              WHERE audit_id = $1
                AND physical_qty IS NOT NULL
                AND physical_qty <> system_qty
                AND (reason IS NULL OR TRIM(reason) = '')`,
            [auditId],
        );
        return parseInt(rows[0].count, 10);
    },

    async countItems(auditId: string): Promise<number> {
        const { rows } = await pool.query(
            `SELECT COUNT(*) FROM product_audit_items WHERE audit_id = $1`,
            [auditId],
        );
        return parseInt(rows[0].count, 10);
    },

    async addHistory(auditId: string, actorId: string | null, action: string, note?: string | null): Promise<void> {
        await pool.query(
            `INSERT INTO product_audit_history (audit_id, actor_id, action, note)
             VALUES ($1, $2, $3, $4)`,
            [auditId, actorId, action, note ?? null],
        );
    },

    async transitionStatus(
        auditId: string,
        salonId: string,
        from: ProductAuditStatus,
        patch: { status: ProductAuditStatus; reviewer_id?: string | null; reviewer_staff_id?: string | null; rejection_reason?: string | null },
    ): Promise<ProductAudit> {
        const { rows } = await pool.query(
            `UPDATE product_audits
                SET status = $1,
                    reviewer_id = COALESCE($2, reviewer_id),
                    reviewer_staff_id = COALESCE($6, reviewer_staff_id),
                    rejection_reason = $3,
                    updated_at = NOW()
              WHERE id = $4 AND salon_id = $5 AND status = $7
              RETURNING *`,
            [patch.status, patch.reviewer_id ?? null, patch.rejection_reason ?? null, auditId, salonId, patch.reviewer_staff_id ?? null, from],
        );
        // Someone else decided first (an approval, say): their decision stands.
        if (!rows.length) throw new AppError(409, "This audit has just been changed by someone else. Refresh and try again.", "INVALID_TRANSITION");
        return rows[0];
    },

    // Approval applies what the count FOUND, not the number counted. For each counted product:
    //     difference = counted - stock at the time of counting
    //     new stock  = stock now + difference
    // so sales, purchases and other movements since the count stay as they are. (Setting stock to the counted number
    // would undo them.) Each difference gets a ledger row, and all of it is one transaction with the status change.
    // Counts are in PACKS (see STOCK_IN_PACKS), stock and the ledger in base units.
    async approveWithAdjustments(
        auditId: string,
        salonId: string,
        reviewerId: string,
        reviewerStaffId: string | null = null,
    ): Promise<{ audit: ProductAudit; adjustedCount: number }> {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            // Locks the audit row so two concurrent Approve clicks can't both
            // pass the status check and double-apply the adjustment.
            const { rows: auditRows } = await client.query(
                `SELECT * FROM product_audits WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
                [auditId, salonId],
            );
            const audit = auditRows[0];
            if (!audit) throw new AppError(404, "Audit not found", "AUDIT_NOT_FOUND");
            if (audit.status !== "pending_review") {
                throw new AppError(409, `Cannot approve an audit that is ${audit.status}`, "INVALID_TRANSITION");
            }

            if (!(await tracksCountSnapshot(client))) {
                throw new AppError(409, "Audits can't be approved until the database is updated (Migration/add_audit_count_snapshot.sql). Nothing was changed.", "AUDIT_MIGRATION_NEEDED");
            }

            // Products are locked in a fixed order, so two approvals can't deadlock each other.
            const { rows: items } = await client.query(
                `SELECT pai.id, pai.product_id, pai.physical_qty, pai.system_qty, pai.reason, pai.count_stock_base, pai.counted_at,
                        p.name AS product_name, COALESCE(p.amount, 0) AS amount, p.bottle_size
                   FROM product_audit_items pai
                   JOIN products p ON p.id = pai.product_id
                  WHERE pai.audit_id = $1
                    AND pai.physical_qty IS NOT NULL
                  ORDER BY pai.product_id
                  FOR UPDATE OF p`,
                [auditId],
            );
            const names = (list: any[]) => list.map((i) => `"${i.product_name}"`).join(", ");
            const unknown = items.filter((i: any) => i.count_stock_base === null);
            if (unknown.length) {
                throw new AppError(409, `The stock at the time of counting isn't known for ${names(unknown)}. Reject the audit, reopen it and enter the counts again.`, "COUNT_SNAPSHOT_MISSING");
            }

            let adjustedCount = 0;
            const adjustedProductIds: string[] = [];
            for (const item of items) {
                // Equal to the system figure on screen = no difference (that figure is rounded to 3 decimals of a pack).
                const difference = Number(item.physical_qty) === Number(item.system_qty)
                    ? 0
                    : stockQty(Number(item.physical_qty) * packSize(item.bottle_size) - Number(item.count_stock_base));
                if (difference === 0) continue;

                // Another audit corrected this product after this count: applying both could correct one loss twice.
                const { rows: corrected } = await client.query(
                    `SELECT 1 FROM stock_ledger l, product_audit_items pai
                      WHERE pai.id = $1 AND l.salon_id = $2 AND l.product_id = pai.product_id AND l.created_at > pai.counted_at
                        AND l.transaction_type IN ('audit_adjustment_in', 'audit_adjustment_out') LIMIT 1`,
                    [item.id, salonId],
                );
                if (corrected.length) {
                    throw new AppError(409, `${names([item])} was corrected by another audit after this count. Reject this audit, reopen it and count it again.`, "RECOUNT_NEEDED");
                }

                const balanceAfter = stockQty(Number(item.amount) + difference);
                if (balanceAfter < 0 && difference < 0 && !(await allowsNegativeStock(client, salonId))) {
                    throw new AppError(409, `${names([item])}: removing the ${Math.abs(difference)} found missing would take stock below zero (${Number(item.amount)} now). Reject the audit, reopen it and count it again.`, "RECOUNT_NEEDED");
                }

                adjustedCount++;
                adjustedProductIds.push(item.product_id);
                await client.query(`UPDATE products SET amount = $1, updated_at = NOW() WHERE id = $2`, [balanceAfter, item.product_id]);
                await writeStockLedger(client, {
                    salonId, productId: item.product_id, branchId: audit.branch_id,
                    type: difference > 0 ? "audit_adjustment_in" : "audit_adjustment_out",
                    quantity: difference, balanceAfter,
                    reference: `Audit: ${audit.name}`, reason: item.reason, notes: `audit_id:${auditId}`, createdBy: reviewerId,
                });
            }

            const { rows: updatedRows } = await client.query(
                `UPDATE product_audits
                    SET status = 'complete', reviewer_id = $1, reviewer_staff_id = $4, rejection_reason = NULL, updated_at = NOW()
                  WHERE id = $2 AND salon_id = $3
                  RETURNING *`,
                [reviewerId, auditId, salonId, reviewerStaffId],
            );

            await client.query(
                `INSERT INTO product_audit_history (audit_id, actor_id, action, note)
                 VALUES ($1, $2, 'Review approved', $3)`,
                [
                    auditId, reviewerId,
                    adjustedCount > 0
                        ? `All differences verified and accepted — stock adjusted for ${adjustedCount} product(s)`
                        : "All differences verified and accepted",
                ],
            );

            await client.query("COMMIT");
            inventoryAlertsService
                .checkAndNotify(adjustedProductIds, salonId)
                .catch(() => { /* logged internally, never blocks the caller */ });
            return { audit: updatedRows[0], adjustedCount };
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async delete(id: string, salonId: string): Promise<void> {
        // Checked inside the DELETE, so an approval arriving at the same moment can't be deleted.
        const { rowCount } = await pool.query(`DELETE FROM product_audits WHERE id = $1 AND salon_id = $2 AND status <> 'complete'`, [id, salonId]);
        if (!rowCount) throw new AppError(409, "A completed audit can't be deleted. It is the record of the stock it changed.", "AUDIT_COMPLETE");
    },
};
