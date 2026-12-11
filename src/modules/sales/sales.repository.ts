import { AppError } from "../../middleware/error.middleware";
import pool, { safeQuery } from "../../config/database";
import { safeColumns } from "../../config/sql-columns";
import logger from "../../config/logger";
import { coStaffOf, percentsFor } from "../commission/sharedService";
import { Sale, SaleItem, CreateSaleBody, UpdateSaleBody } from "./sales.types";
import { getTaxModuleConfig } from "../settings/tax.util";
import { reverseBillLoyalty } from "../payments/bill-loyalty-reversal";
import { holdsStock, notifySaleStock, saleProductUnits, SaleStockResult, StockShortfall, syncSaleStock } from "../inventory/sale-stock";

// Accepts either a plain calendar date ("2026-08-14", no time component —
// treated as midnight UTC) or a full timestamp. Timestamps can arrive in two
// shapes: ISO with a literal "T" separator (what a JS Date.toISOString() or
// an API client sends), or Postgres's own space-separated wire format
// ("2026-08-14 10:30:00+00", e.g. straight off appointments.scheduled_at —
// this DB's pg driver returns timestamp columns as raw strings, see
// config/database.ts's type parsers). The space-separated shape has no "T"
// but DOES have a time component, so it must never fall into the date-only
// branch below — appending 'T00:00:00.000Z' to it produces a string like
// "2026-08-14 10:30:00+00T00:00:00.000Z", which Date() parses as Invalid
// Date, which then fails the INSERT (silently, if the caller's try/catch
// swallows it) instead of ever creating the sale row.
function parseCreatedAt(input: string | undefined | null): Date {
    if (!input) return new Date();
    const hasTimeComponent = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(input);
    if (hasTimeComponent) {
        // Swap the date/time separator, then normalize a bare 2-digit
        // timezone offset ("+00", "-05") to the "+00:00"/"-05:00" form
        // Date() actually accepts — Postgres's wire format can omit the
        // minutes/colon entirely, which Date() otherwise rejects outright
        // (Invalid Date), not just misparses.
        const iso = input.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
        return new Date(iso);
    }
    return new Date(input + 'T00:00:00.000Z');
}

// Remembered only once seen, so running the migration takes effect without a restart.
let coStaffColumnExists = false;
let staffSharesColumnExists = false;

// Extra staff on a service line are written separately, and only when there are
// any, so a bill still saves on a database without add_sale_item_co_staff.sql.
async function saveCoStaff(
    client: import("pg").PoolClient,
    saleItemId: string,
    item: { item_type: string; staff_id?: string | null; co_staff_ids?: string[] | null; staff_shares?: Record<string, number> | null },
): Promise<void> {
    const ids = item.item_type === "service" ? coStaffOf(item) : [];
    if (!ids.length) return;
    if (!coStaffColumnExists) {
        const { rows } = await client.query(
            `SELECT 1 FROM information_schema.columns WHERE table_name = 'sale_items' AND column_name = 'co_staff_ids'`,
        );
        coStaffColumnExists = rows.length > 0;
        if (!coStaffColumnExists) {
            logger.warn("sale_items.co_staff_ids is missing, extra staff not saved on the bill (run Migration/add_sale_item_co_staff.sql)", { saleItemId });
            return;
        }
    }
    await client.query(`UPDATE sale_items SET co_staff_ids = $2::uuid[] WHERE id = $1`, [saleItemId, ids]);

    const staff = [String(item.staff_id ?? ""), ...ids];
    if (!percentsFor(item.staff_shares, staff)) return;
    if (!staffSharesColumnExists) {
        const { rows } = await client.query(
            `SELECT 1 FROM information_schema.columns WHERE table_name = 'sale_items' AND column_name = 'staff_shares'`,
        );
        staffSharesColumnExists = rows.length > 0;
        if (!staffSharesColumnExists) {
            logger.warn("sale_items.staff_shares is missing, the bill is split equally (run Migration/add_sale_item_staff_shares.sql)", { saleItemId });
            return;
        }
    }
    await client.query(`UPDATE sale_items SET staff_shares = $2::jsonb WHERE id = $1`, [saleItemId, JSON.stringify(item.staff_shares)]);
}

export const salesRepository = {
    async findById(id: string): Promise<Sale | null> {
        const { rows } = await safeQuery(() => pool.query(
            `SELECT s.*,
                    c.full_name         AS client_name,
                    c.phone_number      AS client_phone,
                    c.phone_country_code AS client_phone_code,
                    sal.business_name   AS salon_name
             FROM sales s
             LEFT JOIN clients c   ON s.client_id = c.id
             LEFT JOIN salons  sal ON s.salon_id   = sal.id
             WHERE s.id = $1`,
            [id]
        ));
        return rows[0] || null;
    },

    async findByAppointmentId(appointmentId: string): Promise<Sale | null> {
        const { rows } = await safeQuery(() => pool.query(
            `SELECT * FROM sales WHERE appointment_id = $1 LIMIT 1`,
            [appointmentId]
        ));
        return rows[0] || null;
    },

    async findItemsBySaleId(saleId: string): Promise<SaleItem[]> {
        const { rows } = await safeQuery(() => pool.query(
            `SELECT si.id, si.sale_id, si.item_type, si.item_id,
                    COALESCE(si.staff_id, s.staff_id) AS staff_id,
                    si.name, si.quantity, si.unit_price, si.discount_amount, si.total_price,
                    si.tax_amount, si.taxable_amount, si.created_at,
                    -- read through to_jsonb so it works before the column exists
                    to_jsonb(si) -> 'co_staff_ids' AS co_staff_ids,
                    to_jsonb(si) -> 'staff_shares' AS staff_shares
             FROM sale_items si
             JOIN sales s ON si.sale_id = s.id
             WHERE si.sale_id = $1`,
            [saleId]
        ));
        return rows;
    },

    // Batched form of findItemsBySaleId — one query for a whole list of sale
    // ids (e.g. every linked sale in a calendar day's appointment list),
    // grouped by sale_id, instead of one DB round-trip per appointment.
    async findItemsBySaleIds(saleIds: string[]): Promise<Map<string, SaleItem[]>> {
        const result = new Map<string, SaleItem[]>();
        if (saleIds.length === 0) return result;
        const { rows } = await safeQuery(() => pool.query(
            `SELECT si.id, si.sale_id, si.item_type, si.item_id,
                    COALESCE(si.staff_id, s.staff_id) AS staff_id,
                    si.name, si.quantity, si.unit_price, si.discount_amount, si.total_price,
                    si.tax_amount, si.taxable_amount, si.created_at
             FROM sale_items si
             JOIN sales s ON si.sale_id = s.id
             WHERE si.sale_id = ANY($1::uuid[])`,
            [saleIds]
        ));
        rows.forEach((row: SaleItem) => {
            const list = result.get(row.sale_id) ?? [];
            list.push(row);
            result.set(row.sale_id, list);
        });
        return result;
    },

    async list(filters: {
        salon_id?: string; client_id?: string; status?: string; staff_id?: string;
        start_date?: string; end_date?: string; page?: number; limit?: number;
    }): Promise<{ items: Sale[]; pagination: { total: number; page: number; limit: number; total_pages: number } }> {
        const conditions: string[] = [];
        const values: any[] = [];
        let idx = 1;

        if (filters.salon_id) { conditions.push(`s.salon_id = $${idx++}`); values.push(filters.salon_id); }
        if (filters.client_id) { conditions.push(`s.client_id = $${idx++}`); values.push(filters.client_id); }
        if (filters.status) { conditions.push(`s.status = $${idx++}`); values.push(filters.status); }
        if (filters.staff_id) { conditions.push(`s.staff_id = $${idx++}`); values.push(filters.staff_id); }
        if (filters.start_date) { conditions.push(`s.created_at >= $${idx++}::date`); values.push(filters.start_date); }
        if (filters.end_date) { conditions.push(`s.created_at < ($${idx++}::date + interval '1 day')`); values.push(filters.end_date); }

        const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

        // No limit passed => keep pre-existing "fetch everything" behavior
        // (some callers, e.g. revenue aggregates, need the full result set).
        const page = Math.max(1, Number(filters.page ?? 1));
        const limit = filters.limit ? Math.max(1, Number(filters.limit)) : undefined;
        const offset = limit ? (page - 1) * limit : 0;
        const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
        if (limit) values.push(limit, offset);

        const query = `SELECT s.*, c.full_name AS client_name, COUNT(*) OVER() AS total_count
                       FROM sales s
                       LEFT JOIN clients c ON s.client_id = c.id
                       ${whereClause}
                       ORDER BY s.created_at DESC
                       ${limitClause}`;
        const { rows } = await safeQuery(() => pool.query(query, values));
        const total = rows.length ? Number(rows[0].total_count) : 0;
        const items = rows.map(({ total_count, ...r }) => r);
        const effectiveLimit = limit ?? Math.max(total, 1);
        return { items, pagination: { total, page, limit: effectiveLimit, total_pages: Math.max(1, Math.ceil(total / effectiveLimit)) } };
    },

    // ── Service/product line items performed by a single staff member ──────────
    // (for the Staff History "Services" tab — item_type filter narrows to just
    // services when needed; staff attribution falls back to the sale's own
    // staff_id when the line item itself has none, matching the same COALESCE
    // pattern used by findItemsBySaleId/commission calculation.)
    async listItemsByStaff(
        salonId: string,
        staffId: string,
        filters: { item_type?: string; start_date?: string; end_date?: string; page?: number; limit?: number } = {}
    ): Promise<{
        items: (SaleItem & { sale_created_at: string; client_name: string | null; payment_source: string })[];
        pagination: { total: number; page: number; limit: number; total_pages: number };
    }> {
        const conditions: string[] = [`s.salon_id = $1`, `COALESCE(si.staff_id, s.staff_id) = $2`];
        const values: any[] = [salonId, staffId];
        let idx = 3;

        if (filters.item_type) { conditions.push(`si.item_type = $${idx++}`); values.push(filters.item_type); }
        if (filters.start_date) { conditions.push(`s.created_at >= $${idx++}::date`); values.push(filters.start_date); }
        if (filters.end_date) { conditions.push(`s.created_at < ($${idx++}::date + interval '1 day')`); values.push(filters.end_date); }

        const page = Math.max(1, Number(filters.page ?? 1));
        const limit = filters.limit ? Math.max(1, Number(filters.limit)) : undefined;
        const offset = limit ? (page - 1) * limit : 0;
        const limitClause = limit ? `LIMIT $${idx++} OFFSET $${idx++}` : "";
        if (limit) values.push(limit, offset);

        // payment_source = where this specific line item's value came from.
        // Item-level coverage (membership wallet, package) takes precedence — it's
        // tied to this exact item via membership_usage_log / appointments.services —
        // and everything else falls back to the sale's payment method (Cash/Card/
        // UPI/Split/eWallet…). mship/pkg are correlated EXISTS-style lateral joins
        // keyed on service_id (which also holds a product's id for a product
        // redemption — see client-memberships.repository.ts deductWalletAcrossMemberships).
        const { rows } = await safeQuery(() => pool.query(
            `SELECT si.id, si.sale_id, si.item_type, si.item_id,
                    COALESCE(si.staff_id, s.staff_id) AS staff_id,
                    si.name, si.quantity, si.unit_price, si.discount_amount, si.total_price,
                    si.tax_amount, si.taxable_amount, si.created_at,
                    s.created_at AS sale_created_at,
                    c.full_name  AS client_name,
                    CASE
                      WHEN mship.hit IS NOT NULL THEN 'Membership'
                      WHEN pkg.hit   IS NOT NULL THEN 'Package'
                      ELSE COALESCE(NULLIF(TRIM(s.payment_method), ''), '—')
                    END AS payment_source,
                    COUNT(*) OVER() AS total_count
             FROM sale_items si
             JOIN sales s   ON si.sale_id = s.id
             LEFT JOIN clients c ON s.client_id = c.id
             LEFT JOIN LATERAL (
               SELECT 1 AS hit FROM membership_usage_log mul
               WHERE mul.appointment_id = s.appointment_id
                 AND mul.service_id::text = si.item_id::text
               LIMIT 1
             ) mship ON TRUE
             LEFT JOIN LATERAL (
               SELECT 1 AS hit
               FROM appointments a
               CROSS JOIN LATERAL jsonb_array_elements(COALESCE(a.services, '[]'::jsonb)) svc
               WHERE a.id = s.appointment_id
                 AND (svc->>'service_id') = si.item_id::text
                 AND COALESCE((svc->>'is_package_service')::boolean, FALSE) = TRUE
               LIMIT 1
             ) pkg ON TRUE
             WHERE ${conditions.join(" AND ")}
             ORDER BY s.created_at DESC
             ${limitClause}`,
            values
        ));
        const total = rows.length ? Number(rows[0].total_count) : 0;
        const items = rows.map(({ total_count, ...r }) => r);
        const effectiveLimit = limit ?? Math.max(total, 1);
        return { items, pagination: { total, page, limit: effectiveLimit, total_pages: Math.max(1, Math.ceil(total / effectiveLimit)) } };
    },

    async getDailySummary(salonId: string, date?: string): Promise<{ total: string; count: string }> {
        if (date) {
            const { rows } = await safeQuery(() => pool.query(
                `SELECT COALESCE(SUM(total_amount), 0) as total, COUNT(*) as count
                 FROM sales WHERE salon_id = $1 AND DATE(created_at) = $2 AND status = 'completed'`,
                [salonId, date]
            ));
            return { total: rows[0].total.toString(), count: rows[0].count.toString() };
        }
        const { rows } = await safeQuery(() => pool.query(
            `SELECT COALESCE(SUM(total_amount), 0) as total, COUNT(*) as count
             FROM sales WHERE salon_id = $1 AND status = 'completed'`,
            [salonId]
        ));
        return { total: rows[0].total.toString(), count: rows[0].count.toString() };
    },

    // Same cleanup as appointments.repository.ts's deleteById() for a sale
    // reached via its appointment — commission/payments/any package sold on
    // this sale must go too, or they'd survive as orphans (still counted in
    // revenue/commission totals, still showing on the Package Sale Report
    // with no invoice behind them).
    async deleteById(id: string, deletedBy: string | null = null): Promise<Sale | null> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            // First, while the sale and its lines still exist: give back the product stock it took.
            const stock = await syncSaleStock(client, id, { release: true, createdBy: deletedBy, reason: "Sale deleted" });

            const { rows: pkgRows } = await client.query(
                `SELECT id FROM client_packages WHERE sale_id = $1`,
                [id]
            );
            if (pkgRows.length > 0) {
                const pkgIds = pkgRows.map((r: any) => r.id);
                await client.query(
                    `DELETE FROM client_package_service_schedules
                     WHERE client_package_service_id IN (
                       SELECT id FROM client_package_services WHERE client_package_id = ANY($1::uuid[])
                     )`,
                    [pkgIds]
                );
                await client.query(
                    `DELETE FROM client_package_session_history
                     WHERE client_package_service_id IN (
                       SELECT id FROM client_package_services WHERE client_package_id = ANY($1::uuid[])
                     )`,
                    [pkgIds]
                );
                await client.query(`DELETE FROM client_package_services WHERE client_package_id = ANY($1::uuid[])`, [pkgIds]);
                await client.query(`DELETE FROM client_packages WHERE id = ANY($1::uuid[])`, [pkgIds]);
            }

            // Same for a membership sold on this sale — membership_usage_log
            // cascades on its own; client_memberships itself does not.
            await client.query(`DELETE FROM client_memberships WHERE sale_id = $1`, [id]);

            await client.query(`DELETE FROM commission_earned WHERE sale_id = $1`, [id]);
            // Reward points / referral credit this bill earned or spent — must
            // run while the payments rows still exist (the ledger links to them).
            await reverseBillLoyalty(client, { appointmentId: null, saleId: id });
            await client.query(`DELETE FROM payments WHERE appointment_id IN (SELECT appointment_id FROM sales WHERE id = $1 AND appointment_id IS NOT NULL)`, [id]);
            await client.query(`DELETE FROM sale_items WHERE sale_id = $1`, [id]);
            const { rows } = await client.query(`DELETE FROM sales WHERE id = $1 RETURNING *`, [id]);
            await client.query('COMMIT');
            notifySaleStock(stock);
            return rows[0] || null;
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    },

    // importBatchId marks a bill from Bulk Billing Import. It is a separate argument so no request body can set it.
    async create(data: CreateSaleBody, createdBy: string | null, shortfall: StockShortfall = "reject", importBatchId?: string): Promise<Sale> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            // Two independent call sites can race to create the sale for the same
            // appointment (payments.service.ts's auto-create-on-completed-payment,
            // and appointments.service.ts's checkout -> recordTransaction, fired
            // back-to-back by usePayment.ts without awaiting one before the other).
            // recordTransaction's own findByAppointmentId check happens BEFORE this
            // transaction starts, so it can't see a sale the other request is still
            // mid-COMMIT on. Lock on the appointment id here so the second caller
            // blocks until the first's transaction finishes, then re-check for an
            // existing sale inside the lock before inserting a duplicate.
            if (data.appointment_id) {
                await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [data.appointment_id]);
                const { rows: dupRows } = await client.query(
                    `SELECT id FROM sales WHERE appointment_id = $1 LIMIT 1`,
                    [data.appointment_id]
                );
                if (dupRows[0]) {
                    await client.query('COMMIT');
                    const existing = await this.findById(dupRows[0].id);
                    if (existing) return existing;
                }
            }

            let subtotal = 0;
            data.items.forEach(item => {
                const discAmt = item.discount_amount ? parseFloat(item.discount_amount) : 0;
                subtotal += item.quantity * parseFloat(item.unit_price) - discAmt;
            });
            const discountAmt = data.discount_amount ? parseFloat(data.discount_amount) : 0;
            const taxAmt      = data.tax_amount      ? parseFloat(data.tax_amount)      : 0;
            const exChargesAmt = data.ex_charges     ? parseFloat(data.ex_charges)      : 0;
            // tip_amount is still stored as its own column (below) but is
            // NEVER part of this total — matches pricing.engine.ts's
            // identical (now unconditional) exclusion. tip_added_to_salon
            // is stored for historical/audit purposes only; no longer read
            // here. ex_charges always counts (a client-facing surcharge the
            // business actually keeps), unlike tip.
            const tipAddedToSalon = !!data.tip_added_to_salon;
            // Rounded to the nearest rupee — same rounding pricing.engine.ts applies
            // to grandTotal at checkout (the actual amount collected from the
            // client, and what the bill/receipt displays). Storing the raw
            // unrounded sum here instead meant sales.total_amount (what every
            // report reads) could differ from the real charged amount by up to
            // ~₹1 — e.g. a ₹1650.60 raw total showed as ₹1651 on the bill but
            // ₹1650.60 in reports, for the same sale.
            const travelAmt = data.travel_charge ? parseFloat(data.travel_charge) : 0;
            const total = Math.round(subtotal - discountAmt + taxAmt + exChargesAmt + travelAmt);
            const { invoice_prefix } = await getTaxModuleConfig(data.salon_id);
            const createdAtVal = parseCreatedAt(data.created_at);

            // Per-salon sequential invoice numbers (1, 2, 3, ...). The UPDATE...
            // RETURNING serializes on the salon's own row under Postgres row-level
            // locking, so concurrent inserts for the same salon never READ the same
            // sequence number. But next_invoice_seq can still drift behind reality
            // (e.g. a row was inserted directly, or a prior attempt's INSERT failed
            // for an unrelated reason after the counter had already been bumped by
            // an earlier successful transaction that this one didn't know about) —
            // if the resulting invoice_number collides with one already used
            // (sales_invoice_number_salon_key), bump the counter again and retry
            // rather than failing the whole sale outright.
            let sale: any;
            for (let attempt = 0; ; attempt++) {
                const { rows: seqRows } = await client.query(
                    `UPDATE salons SET next_invoice_seq = next_invoice_seq + 1
                     WHERE id = $1 RETURNING next_invoice_seq - 1 AS seq`,
                    [data.salon_id]
                );
                const seq = seqRows[0].seq;
                const invoiceNumber = `${invoice_prefix || "INV"}-${String(seq).padStart(5, "0")}`;

                // SAVEPOINT so a collision here only unwinds this one INSERT —
                // without it, Postgres marks the whole transaction aborted on
                // error, and the next loop iteration's UPDATE would fail too.
                await client.query('SAVEPOINT sale_insert_attempt');
                try {
                    const saleResult = await client.query(
                        `INSERT INTO sales (
                            salon_id, client_id, appointment_id, staff_id, status, subtotal,
                            discount_amount, tip_amount, tip_added_to_salon, tip_breakdown, tax_amount, ex_charges, total_amount, payment_method,
                            payment_reference, notes, invoice_number, created_by, created_at,
                            coupon_code, discount_percent, discount_type,
                            manual_discount_amount, coupon_id, coupon_discount_amount, coupon_discount_type,
                            referral_discount_amount, referral_id, referral_source, travel_charge
                        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30) RETURNING *`,
                        [
                            data.salon_id, data.client_id || null, data.appointment_id || null, data.staff_id || null,
                            data.status || 'draft', subtotal.toString(), data.discount_amount || '0',
                            data.tip_amount || '0', tipAddedToSalon, JSON.stringify(data.tip_breakdown ?? []),
                            data.tax_amount || '0', data.ex_charges || '0', total.toString(),
                            data.payment_method ? data.payment_method.toLowerCase() : null, data.payment_reference || null, data.notes || null,
                            invoiceNumber, createdBy, createdAtVal,
                            data.coupon_code || null, data.discount_percent || null, data.discount_type || null,
                            data.manual_discount_amount || '0', data.coupon_id || null,
                            data.coupon_discount_amount || '0', data.coupon_discount_type || null,
                            data.referral_discount_amount || '0', data.referral_id || null, data.referral_source || null,
                            data.travel_charge || '0',
                        ]
                    );
                    await client.query('RELEASE SAVEPOINT sale_insert_attempt');
                    sale = saleResult.rows[0];
                    break;
                } catch (insertErr: any) {
                    await client.query('ROLLBACK TO SAVEPOINT sale_insert_attempt');
                    const isInvoiceCollision = insertErr?.code === '23505'
                        && insertErr?.constraint === 'sales_invoice_number_salon_key';
                    if (!isInvoiceCollision || attempt >= 5) throw insertErr;
                    // Retry with a fresh sequence number — the loop's next
                    // iteration re-reads/re-increments next_invoice_seq.
                }
            }

            for (const item of data.items) {
                const discAmt       = item.discount_amount ? parseFloat(item.discount_amount) : 0;
                const itemTotal     = item.quantity * parseFloat(item.unit_price) - discAmt;
                const inserted = await client.query(
                    `INSERT INTO sale_items (
                        sale_id, item_type, item_id, staff_id, name, quantity, unit_price, discount_amount, total_price, tax_amount, taxable_amount
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
                    [sale.id, item.item_type, item.item_id || null, item.staff_id || null,
                     item.name, item.quantity, item.unit_price, item.discount_amount || '0', itemTotal.toString(),
                     item.tax_amount || '0', item.taxable_amount || '0']
                );
                await saveCoStaff(client, inserted.rows[0]?.id, item);
            }

            // Set before the stock step, which takes nothing for an imported past bill.
            if (importBatchId) await client.query(`UPDATE sales SET import_batch_id = $2 WHERE id = $1`, [sale.id, importBatchId]);

            // The stock is taken in the same transaction: without enough of it the sale isn't saved at all.
            const stock = await syncSaleStock(client, sale.id, { createdBy, shortfall });

            await client.query('COMMIT');
            notifySaleStock(stock);
            return sale;
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    },

    async update(id: string, patch: UpdateSaleBody, updatedBy: string | null = null, shortfall: StockShortfall = "reject"): Promise<Sale> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            // Taken first, so a checkout's stock step never reads this bill half-changed.
            const { rows: lockedRows } = await client.query(`SELECT status, travel_charge FROM sales WHERE id = $1 FOR UPDATE`, [id]);

            const { items, ...rest } = patch;
            const salePatch = safeColumns(rest, { block: ["id", "salon_id", "updated_at"] });
            // What the bill held before this save, to compare with once its lines are replaced.
            const statusBefore = lockedRows[0]?.status;
            const unitsBefore = items && items.length > 0 ? await saleProductUnits(client, id) : undefined;

            // A bill edit applies only what changed: added products are taken, removed ones given back. Cancelling or
            // refunding gives everything back; changing back to completed takes it again (only for sales with a stock record).
            const syncStock = async (): Promise<SaleStockResult | null> => {
                const status = (salePatch as any).status;
                if (!(items && items.length > 0) && status === undefined) return null;
                const isBillEdit = !!unitsBefore && holdsStock(statusBefore) && holdsStock(status ?? statusBefore);
                return syncSaleStock(client, id, {
                    ...(isBillEdit ? { unitsBefore } : { onlyIfTracked: true }), createdBy: updatedBy, shortfall,
                    reason: status === "cancelled" ? "Sale cancelled" : status === "refunded" ? "Sale refunded" : "Bill changed",
                });
            };
            const commit = async () => {
                const stock = await syncStock();
                await client.query('COMMIT');
                if (stock) notifySaleStock(stock);
            };

            // If items are provided: replace all items and recalculate totals
            if (items && items.length > 0) {
                await client.query(`DELETE FROM sale_items WHERE sale_id = $1`, [id]);

                let subtotal = 0;
                for (const item of items) {
                    const discAmt   = item.discount_amount ? parseFloat(item.discount_amount) : 0;
                    const itemTotal = item.quantity * parseFloat(item.unit_price) - discAmt;
                    subtotal += itemTotal;
                    const inserted = await client.query(
                        `INSERT INTO sale_items (
                            sale_id, item_type, item_id, staff_id, name, quantity, unit_price, discount_amount, total_price, tax_amount, taxable_amount
                        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
                        [id, item.item_type, item.item_id || null, item.staff_id || null,
                         item.name, item.quantity, item.unit_price, item.discount_amount || '0', itemTotal.toString(),
                         item.tax_amount || '0', item.taxable_amount || '0']
                    );
                    await saveCoStaff(client, inserted.rows[0]?.id, item);
                }

                const discountAmt  = salePatch.discount_amount ? parseFloat(salePatch.discount_amount) : 0;
                const taxAmt       = salePatch.tax_amount      ? parseFloat(salePatch.tax_amount)      : 0;
                const exChargesAmt = salePatch.ex_charges      ? parseFloat(salePatch.ex_charges)      : 0;
                // tip_amount is never part of this total — see create()'s
                // identical (unconditional) exclusion and comment.
                // A caller that doesn't mention the travel charge leaves the stored one in the total.
                const travelAmt    = Number((salePatch as any).travel_charge ?? lockedRows[0]?.travel_charge) || 0;
                const total        = Math.round(subtotal - discountAmt + taxAmt + exChargesAmt + travelAmt);

                const setParts: string[] = ['subtotal = $1', 'total_amount = $2', 'updated_at = NOW()'];
                const values: any[]      = [subtotal.toString(), total.toString()];
                let idx = 3;

                const extraFields = [
                    'client_id', 'discount_amount', 'tip_amount', 'tip_added_to_salon', 'tip_breakdown', 'tax_amount', 'ex_charges', 'travel_charge', 'notes', 'status', 'payment_method', 'payment_reference', 'created_at',
                    'coupon_code', 'discount_percent', 'discount_type',
                    'manual_discount_amount', 'coupon_id', 'coupon_discount_amount', 'coupon_discount_type',
                    'referral_discount_amount', 'referral_id', 'referral_source',
                ];
                const JSONB_SALE_FIELDS = new Set(['tip_breakdown']);
                for (const key of extraFields) {
                    if (key in salePatch && (salePatch as any)[key] !== undefined) {
                        if (JSONB_SALE_FIELDS.has(key)) {
                            setParts.push(`${key} = $${idx++}::jsonb`);
                            values.push(JSON.stringify((salePatch as any)[key]));
                            continue;
                        }
                        setParts.push(`${key} = $${idx++}`);
                        const val = key === 'created_at'
                            ? parseCreatedAt((salePatch as any)[key])
                            : key === 'payment_method' && typeof (salePatch as any)[key] === 'string'
                            ? (salePatch as any)[key].toLowerCase()
                            : (salePatch as any)[key];
                        values.push(val);
                    }
                }
                values.push(id);

                const { rows } = await client.query(
                    `UPDATE sales SET ${setParts.join(', ')} WHERE id = $${idx} RETURNING *`,
                    values
                );
                await commit();
                return rows[0];
            }

            // No items — just patch sale-level fields
            const keys = Object.keys(salePatch) as (keyof typeof salePatch)[];
            if (keys.length === 0) {
                const { rows } = await client.query(`SELECT * FROM sales WHERE id = $1`, [id]);
                await client.query('COMMIT');
                return rows[0];
            }

            const setParts: string[] = [];
            const values: any[]      = [];
            keys.forEach((k, i) => {
                if (String(k) === 'tip_breakdown') {
                    setParts.push(`${String(k)} = $${i + 1}::jsonb`);
                    values.push(JSON.stringify((salePatch as any)[k]));
                    return;
                }
                setParts.push(`${String(k)} = $${i + 1}`);
                const val = k === 'created_at'
                    ? parseCreatedAt((salePatch as any)[k])
                    : k === 'payment_method' && typeof (salePatch as any)[k] === 'string'
                    ? (salePatch as any)[k].toLowerCase()
                    : (salePatch as any)[k];
                values.push(val);
            });
            setParts.push(`updated_at = NOW()`);
            values.push(id);

            const { rows } = await client.query(
                `UPDATE sales SET ${setParts.join(', ')} WHERE id = $${values.length} RETURNING *`,
                values
            );
            await commit();
            return rows[0];
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    },

    // Draft → completed, and its stock, in one transaction: without enough stock it stays a draft.
    async checkout(id: string, params: { payment_method: string; payment_reference?: string; status?: "completed" }, checkedOutBy: string | null = null): Promise<Sale> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            // Only a draft: of two checkouts at once, one finds it already completed.
            const { rows } = await client.query(
                `UPDATE sales SET payment_method = $2, payment_reference = $3, status = $4, updated_at = NOW() WHERE id = $1 AND status = 'draft' RETURNING *`,
                [id, params.payment_method?.toLowerCase() ?? null, params.payment_reference || null, params.status || 'completed']
            );
            if (!rows[0]) throw new AppError(400, "Only draft sales can be checked out", "BAD_REQUEST");
            const stock = await syncSaleStock(client, id, { createdBy: checkedOutBy });
            await client.query('COMMIT');
            notifySaleStock(stock);
            return rows[0];
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    },

    // Moves revenue/commission credit to a new staff member for whichever
    // sale is linked to this appointment — called when a paid/partial
    // appointment is reassigned to a different staff (calendar drag-drop or
    // manual edit), so Staff Performance/Commission reports follow the
    // reassignment instead of still crediting whoever the sale was
    // originally attributed to. Updates every line item's staff_id too
    // (not just the sale-level one), matching the "new staff owns the whole
    // sale" rule — a no-op if the appointment has no linked sale yet
    // (unpaid/booked appointments have nothing to reassign).
    // `keepLineStaff`: the same edit already rewrote the lines with each line's
    // own staff, so only the sale itself moves; overwriting every line would
    // hand other people's services to the new main staff member.
    async reassignStaffForAppointment(appointmentId: string, newStaffId: string, keepLineStaff = false): Promise<void> {
        await safeQuery(() => pool.query(
            `UPDATE sales SET staff_id = $2, updated_at = NOW() WHERE appointment_id = $1`,
            [appointmentId, newStaffId]
        ));
        if (keepLineStaff) return;
        await safeQuery(() => pool.query(
            `UPDATE sale_items si SET staff_id = $2
             FROM sales s
             WHERE si.sale_id = s.id AND s.appointment_id = $1`,
            [appointmentId, newStaffId]
        ));
    },

    // Re-dates the whole recorded bill for whichever sale is linked to this
    // appointment — called when a paid/partial appointment's date is changed.
    //
    // Every sales report dates its rows off sales.created_at (128 references in
    // reports.repository.ts — Sales Summary, Daily Sheet, Product Retail,
    // Service Sale, GST, Product Margin, Client Revenue, Staff Performance,
    // Staff Item Sales, Package/Member Sale, ...), each with its own inline
    // date filter rather than a shared helper. So there is nothing to fix on
    // the read side: correcting the stored timestamp here is what moves the
    // bill in all of them at once.
    //
    // sale_items and payments carry their own created_at that several of those
    // reports filter on independently, so they move together with the sale —
    // leaving either behind would re-date the bill in most reports but not all,
    // which is worse than not moving it at all.
    //
    // A no-op for booked/unpaid appointments, which have no linked sale yet.
    async updateDateForAppointment(appointmentId: string, newDate: string | Date): Promise<void> {
        const when = newDate instanceof Date ? newDate : parseCreatedAt(newDate);
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `UPDATE sales SET created_at = $2, updated_at = NOW() WHERE appointment_id = $1`,
                [appointmentId, when]
            );
            await client.query(
                `UPDATE sale_items si SET created_at = $2
                 FROM sales s WHERE si.sale_id = s.id AND s.appointment_id = $1`,
                [appointmentId, when]
            );
            // payments.created_at is `timestamp WITHOUT time zone` (unlike
            // sales/sale_items, which are WITH) and its existing rows hold UTC
            // wall time. Binding the Date directly let the driver serialize it
            // with this machine's local offset, and Postgres then keeps the
            // wall-clock part while discarding that offset — silently landing
            // the payment 5:30 ahead of its own sale on an IST machine.
            // Converting explicitly pins it to UTC wall time regardless of
            // where the server runs.
            await client.query(
                `UPDATE payments SET created_at = ($2::timestamptz AT TIME ZONE 'UTC') WHERE appointment_id = $1`,
                [appointmentId, when]
            );
            await client.query('COMMIT');
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    },

    async exportList(filters: { salon_id?: string; status?: string; date?: string }): Promise<Sale[]> {
        const conditions: string[] = [];
        const values: any[] = [];
        let idx = 1;

        if (filters.salon_id) { conditions.push(`salon_id = $${idx++}`);          values.push(filters.salon_id); }
        if (filters.status)   { conditions.push(`status = $${idx++}`);             values.push(filters.status);   }
        if (filters.date)     { conditions.push(`DATE(created_at) = $${idx++}`);   values.push(filters.date);     }

        const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        const query = `SELECT * FROM sales ${whereClause} ORDER BY created_at DESC`;
        const { rows } = await safeQuery(() => pool.query(query, values));
        return rows;
    }
};