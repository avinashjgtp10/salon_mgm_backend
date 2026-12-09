import { randomUUID } from "crypto";
import pool from "../../config/database";
import { deliveryLine, money, priceChange } from "./bill-math";
import { AppError } from "../../middleware/error.middleware";
import { productInventoryRepository } from "./product-inventory.repository";
import { CreateOrderDTO, ListOrderFilters, Order, OrderItem, OrderSignature, ReceiveOrderDTO } from "./orders.types";
import { purchasesRepository } from "./purchases.repository";
import { allocatePayments, loadAllocations } from "./payment-allocation";

// Schema (orders, order_items, order_signatures, salons.next_order_seq) is
// NOT self-migrated from here — per project policy, schema changes are never
// auto-run. See Migration/create_orders_tables.sql; run it by hand against
// each environment before using this module.

// The order a repeated request already created, or null for a first request. The same id with other contents is
// refused: returning the old order would silently drop what the user changed.
async function findRepeated(client: { query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }> }, orderId: string, data: CreateOrderDTO, salonId: string): Promise<Order | null> {
    const { rows } = await client.query(`SELECT * FROM orders WHERE id = $1`, [orderId]);
    const order = rows[0];
    if (!order) return null;
    const { rows: items } = await client.query(`SELECT * FROM order_items WHERE order_id = $1 ORDER BY created_at ASC`, [orderId]);
    const signature = (lines: { product_id: string; qty: unknown; cost_price: unknown }[]) =>
        lines.map((l) => [String(l.product_id).toLowerCase(), Number(l.qty).toFixed(3), Number(l.cost_price).toFixed(2)].join(":")).sort().join("|");
    if (order.salon_id !== salonId || order.supplier_id !== data.supplier_id || signature(items) !== signature(data.items)) {
        throw new AppError(409, "This order was already saved with different products. Check My orders before placing it again.", "ORDER_ALREADY_SAVED");
    }
    return { ...order, items };
}

/** 'YYYY-MM-DD' plus whole days, as 'YYYY-MM-DD' (no time zone surprises). */
const addDays = (date: string, days: number): string | null => {
    const d = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
};

export const ordersRepository = {
    /**
     * Records a purchase order document — header + line items, its own
     * sequential order number. Creating an Order itself never touches
     * products.amount or stock_movements: an Order precedes receiving, it
     * doesn't record a delivery — see receive() below for the step that does.
     *
     * Per-line math (see NewOrderPage): discount_percent is a percentage,
     * cost_price is entered tax-exclusive so cost_wo_tax === cost_price,
     * total_cost_wo_tax = cost_wo_tax * qty after the discount, and total_tax
     * is that discounted base multiplied by the order's flat tax_rate (Tax Group's rate, not a
     * per-line rate — see CreateOrderDTO.tax_rate).
     */
    /**
     * The PO number the NEXT order created for this salon will get — a read-only
     * preview of create()'s own counter (salons.next_order_seq, same PO-0001
     * format), shown on the New Purchase Order form. It does not reserve the
     * number: the real one is assigned atomically inside create(), so two people
     * opening the form at once may see the same preview, but never get duplicates.
     */
    async getNextOrderNumber(salonId: string): Promise<string> {
        const { rows } = await pool.query(`SELECT next_order_seq FROM salons WHERE id = $1`, [salonId]);
        const seq = Number(rows[0]?.next_order_seq ?? 1);
        return `PO-${String(seq).padStart(4, "0")}`;
    },

    async create(data: CreateOrderDTO, salonId: string, createdBy: string): Promise<Order> {
        const taxRate = data.tax_rate ?? 0;
        const orderId = data.request_id?.toLowerCase() ?? randomUUID();

        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            if (data.request_id) {
                // Two copies of one request take turns here, so the second one finds what the first saved.
                await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [orderId]);
                const saved = await findRepeated(client, orderId, data, salonId);
                if (saved) {
                    await client.query("COMMIT");
                    return saved;
                }
            }

            // Per-salon sequential order numbers — same retry pattern as
            // purchasesRepository.create()'s purchase_number generation.
            let order: any;
            for (let attempt = 0; ; attempt++) {
                const { rows: seqRows } = await client.query(
                    `UPDATE salons SET next_order_seq = next_order_seq + 1
                     WHERE id = $1 RETURNING next_order_seq - 1 AS seq`,
                    [salonId],
                );
                const seq = seqRows[0].seq;
                // PO-0001 format. Orders created before this change keep their
                // ORD-00001 numbers (order_number is never rewritten); both share
                // the same per-salon sequence + UNIQUE(salon_id, order_number).
                const orderNumber = `PO-${String(seq).padStart(4, "0")}`;

                await client.query("SAVEPOINT order_insert_attempt");
                try {
                    const orderResult = await client.query(
                        `INSERT INTO orders (
                           id, salon_id, order_number, status, supplier_id,
                           delivery_address, delivery_instructions, order_date,
                           remark, ref_number, payment_terms_days,
                           shipment_date, delivery_date,
                           tax_type, tax_group, terms_conditions, signature_url,
                           shipping_cost, created_by
                         ) VALUES ($19,$1,$2,$3,$4,$5,$6,COALESCE($7, CURRENT_DATE),$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
                         RETURNING *`,
                        [
                            salonId, orderNumber, data.status === "draft" ? "draft" : "sent", data.supplier_id,
                            data.delivery_address ?? null, data.delivery_instructions ?? null, data.order_date ?? null,
                            data.remark ?? null, data.ref_number ?? null, data.payment_terms_days ?? null,
                            data.shipment_date ?? null, data.delivery_date ?? null,
                            data.tax_type, data.tax_group ?? null, data.terms_conditions ?? null, data.signature_url ?? null,
                            data.shipping_cost ?? 0, createdBy, orderId,
                        ],
                    );
                    await client.query("RELEASE SAVEPOINT order_insert_attempt");
                    order = orderResult.rows[0];
                    break;
                } catch (insertErr: any) {
                    await client.query("ROLLBACK TO SAVEPOINT order_insert_attempt");
                    const isCollision = insertErr?.code === "23505"
                        && insertErr?.constraint === "orders_salon_id_order_number_key";
                    if (!isCollision || attempt >= 5) throw insertErr;
                }
            }

            let totalQuantity = 0;
            let totalPrice = 0;
            const items: OrderItem[] = [];

            for (const item of data.items) {
                const discountPercent = item.discount_percent ?? 0;
                const costWoTax = item.cost_price;
                // Discount comes off the cost first; tax is charged on what is
                // left. total_cost_wo_tax is therefore the discounted, pre-tax amount.
                const totalCostWoTax = costWoTax * item.qty * (1 - discountPercent / 100);
                const totalTax = totalCostWoTax * (taxRate / 100);

                totalQuantity += item.qty;
                totalPrice += totalCostWoTax;

                const { rows: itemRows } = await client.query(
                    `INSERT INTO order_items (
                       order_id, product_id, product_code, qty, selling_price,
                       discount_percent, cost_price, cost_wo_tax, total_cost_wo_tax, total_tax, expiry_date
                     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                     RETURNING *`,
                    [
                        order.id, item.product_id, item.product_code ?? null, item.qty, item.selling_price,
                        discountPercent, item.cost_price, costWoTax, totalCostWoTax, totalTax, item.expiry_date ?? null,
                    ],
                );
                items.push(itemRows[0]);
            }

            // total_price is the grand total shown as "TOTAL" in the Order
            // Summary — line totals (after per-line discount) plus tax and
            // shipping, not just the raw line subtotal.
            const totalTaxAmount = items.reduce((sum, item) => sum + Number(item.total_tax), 0);
            const shippingCost = data.shipping_cost ?? 0;
            const grandTotal = totalPrice + totalTaxAmount + shippingCost;

            const { rows: updatedOrderRows } = await client.query(
                `UPDATE orders SET total_quantity = $1, total_price = $2, updated_at = NOW() WHERE id = $3 RETURNING *`,
                [totalQuantity, grandTotal, order.id],
            );
            order = updatedOrderRows[0];

            await client.query("COMMIT");
            return { ...order, items };
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    /**
     * Replaces an order's header fields and line items in one transaction —
     * order_number and created_by are never touched. Items are deleted and
     * re-inserted rather than diffed line-by-line (same "whole document"
     * mental model as create()); totals are recomputed with the exact same
     * math so an edited order's Order Summary can't drift from a fresh one's.
     */
    async update(id: string, data: CreateOrderDTO, salonId: string): Promise<Order | null> {
        const taxRate = data.tax_rate ?? 0;

        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            const { rows: existingRows } = await client.query(
                `SELECT id, status FROM orders WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
                [id, salonId],
            );
            if (!existingRows.length) {
                await client.query("ROLLBACK");
                return null;
            }

            // Only a draft or a placed ("sent") order can be edited. Once any stock
            // has been received, or the order is closed, its lines are a record.
            if (existingRows[0].status !== "draft" && existingRows[0].status !== "sent") {
                throw new AppError(400, "Only a draft or an ordered order can be edited", "ORDER_NOT_EDITABLE");
            }

            // Items are replaced wholesale below, which would zero whatever the Verify
            // Order tab (and Receive) already recorded. Capture it per product first and
            // put it back on the re-inserted line. SELECT * + `?? 0` so a database that
            // doesn't have the verified columns yet still works (nothing to preserve).
            const { rows: oldItems } = await client.query(
                `SELECT * FROM order_items WHERE order_id = $1`,
                [id],
            );
            const carried = new Map<string, { received: number; damaged: number; rejected: number; verified: number; verifiedDamaged: number }>();
            for (const old of oldItems) {
                const prev = carried.get(old.product_id) ?? { received: 0, damaged: 0, rejected: 0, verified: 0, verifiedDamaged: 0 };
                prev.received        += Number(old.received_qty ?? 0);
                prev.damaged         += Number(old.damaged_qty ?? 0);
                prev.rejected        += Number(old.rejected_qty ?? 0);
                prev.verified        += Number(old.verified_qty ?? 0);
                prev.verifiedDamaged += Number(old.verified_damaged_qty ?? 0);
                carried.set(old.product_id, prev);
            }
            for (const [productId, c] of carried) {
                const kept = data.items.filter((i) => i.product_id === productId);
                const newQty = kept.reduce((sum, i) => sum + i.qty, 0);
                const accounted = Math.max(c.received + c.damaged + c.rejected, c.verified + c.verifiedDamaged);
                if (accounted > 0 && !kept.length) {
                    throw new AppError(400, "A product that has already been verified can't be removed from the order", "VALIDATION_ERROR");
                }
                if (accounted > 0 && newQty + 0.001 < accounted) {
                    throw new AppError(400, `Quantity can't go below the ${accounted} already verified for a product`, "VALIDATION_ERROR");
                }
            }

            await client.query(
                `UPDATE orders SET
                   supplier_id = $1, delivery_address = $2, delivery_instructions = $3,
                   order_date = COALESCE($4, order_date), remark = $5, ref_number = $6,
                   payment_terms_days = $7, shipment_date = $8, delivery_date = $9,
                   tax_type = $10, tax_group = $11, terms_conditions = $12,
                   signature_url = $13, shipping_cost = $14, updated_at = NOW()
                 WHERE id = $15`,
                [
                    data.supplier_id, data.delivery_address ?? null, data.delivery_instructions ?? null,
                    data.order_date ?? null, data.remark ?? null, data.ref_number ?? null,
                    data.payment_terms_days ?? null, data.shipment_date ?? null, data.delivery_date ?? null,
                    data.tax_type, data.tax_group ?? null, data.terms_conditions ?? null,
                    data.signature_url ?? null, data.shipping_cost ?? 0, id,
                ],
            );

            await client.query(`DELETE FROM order_items WHERE order_id = $1`, [id]);

            let totalQuantity = 0;
            let totalPrice = 0;
            const items: OrderItem[] = [];

            for (const item of data.items) {
                const discountPercent = item.discount_percent ?? 0;
                const costWoTax = item.cost_price;
                // Discount comes off the cost first; tax is charged on what is
                // left. total_cost_wo_tax is therefore the discounted, pre-tax amount.
                const totalCostWoTax = costWoTax * item.qty * (1 - discountPercent / 100);
                const totalTax = totalCostWoTax * (taxRate / 100);

                totalQuantity += item.qty;
                totalPrice += totalCostWoTax;

                const { rows: itemRows } = await client.query(
                    `INSERT INTO order_items (
                       order_id, product_id, product_code, qty, selling_price,
                       discount_percent, cost_price, cost_wo_tax, total_cost_wo_tax, total_tax, expiry_date
                     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                     RETURNING *`,
                    [
                        id, item.product_id, item.product_code ?? null, item.qty, item.selling_price,
                        discountPercent, item.cost_price, costWoTax, totalCostWoTax, totalTax, item.expiry_date ?? null,
                    ],
                );
                let insertedItem = itemRows[0];

                // Hand the product's previously recorded received/verified quantities
                // back to its first re-inserted line (see the capture above).
                const c = carried.get(item.product_id);
                if (c && (c.received > 0 || c.damaged > 0 || c.rejected > 0 || c.verified > 0 || c.verifiedDamaged > 0)) {
                    carried.delete(item.product_id);
                    const { rows: restored } = await client.query(
                        `UPDATE order_items
                            SET received_qty = $1, damaged_qty = $2, rejected_qty = $6,
                                verified_qty = $3, verified_damaged_qty = $4
                          WHERE id = $5
                      RETURNING *`,
                        [c.received, c.damaged, c.verified, c.verifiedDamaged, insertedItem.id, c.rejected],
                    );
                    insertedItem = restored[0];
                }
                items.push(insertedItem);
            }

            const totalTaxAmount = items.reduce((sum, item) => sum + Number(item.total_tax), 0);
            const shippingCost = data.shipping_cost ?? 0;
            const grandTotal = totalPrice + totalTaxAmount + shippingCost;

            const { rows: updatedOrderRows } = await client.query(
                `UPDATE orders SET total_quantity = $1, total_price = $2, updated_at = NOW()
                 WHERE id = $3 RETURNING *`,
                [totalQuantity, grandTotal, id],
            );

            await client.query("COMMIT");
            return { ...updatedOrderRows[0], items };
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
    },

    async list(filters: ListOrderFilters, salonId: string): Promise<{ data: Order[]; total: number }> {
        const conditions: string[] = [`o.salon_id = $1`];
        const values: unknown[] = [salonId];
        let idx = 2;

        if (filters.search) {
            conditions.push(`(o.order_number ILIKE $${idx} OR sup.name ILIKE $${idx})`);
            values.push(`%${filters.search}%`);
            idx++;
        }
        if (filters.status) {
            if (Array.isArray(filters.status)) {
                conditions.push(`o.status = ANY($${idx++}::varchar[])`);
                values.push(filters.status);
            } else if (filters.status === "partially_received") {
                // Verify Order also picks up a "sent" order the moment
                // "Confirm Order" has been clicked on it (see
                // startVerification below) — not just orders that already
                // have partial receipts.
                conditions.push(
                    `(o.status = $${idx} OR (o.status = 'sent' AND o.verification_started_at IS NOT NULL))`
                );
                values.push(filters.status);
                idx++;
            } else if (filters.status === "sent") {
                // The Ordered list shows only orders that are still just
                // Ordered. Once "Confirm Order" has been clicked
                // (verification_started_at set) the order belongs to Verify
                // Order — which picks it up by the same column, above — so it
                // must not ALSO stay here, or one order sits on two tabs.
                conditions.push(`(o.status = $${idx} AND o.verification_started_at IS NULL)`);
                values.push(filters.status);
                idx++;
            } else {
                conditions.push(`o.status = $${idx++}`);
                values.push(filters.status);
            }
        }
        if (filters.supplier_id) {
            conditions.push(`o.supplier_id = $${idx++}`);
            values.push(filters.supplier_id);
        }

        const where = `WHERE ${conditions.join(" AND ")}`;
        const page = Math.max(1, filters.page ?? 1);
        const limit = Math.min(200, Math.max(1, filters.limit ?? 20));
        const offset = (page - 1) * limit;

        const { rows: countRows } = await pool.query(
            `SELECT COUNT(*) FROM orders o LEFT JOIN suppliers sup ON sup.id = o.supplier_id ${where}`,
            values,
        );
        const total = parseInt(countRows[0].count, 10);

        const { rows } = await pool.query(
            `SELECT o.*, sup.name AS supplier_name,
                    (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id)::int AS item_count
               FROM orders o
               LEFT JOIN suppliers sup ON sup.id = o.supplier_id
               ${where}
              ORDER BY o.created_at DESC
              LIMIT $${idx++} OFFSET $${idx++}`,
            [...values, limit, offset],
        );

        return { data: rows, total };
    },

    /**
     * Every order of the salon with its payment figures, for the My Orders page, in a fixed number of queries (3) however many orders
     * there are. Replaces the page's old "list, then getById for each row" pattern.
     *
     * The paid / pending / status figures are exactly the ones getById() gives: payments of a supplier clear that supplier's purchases
     * oldest first (same order as purchasesRepository.getOrderPaymentSummary), and each order takes the share that landed on the
     * purchase(s) created when it was received. That rule is repeated here in memory, once per supplier, instead of once per order.
     */
    async listWithPayments(salonId: string, opts: { includeDrafts?: boolean } = {}): Promise<{ data: Order[]; total: number }> {
        const { rows: orders } = await pool.query(
            `SELECT o.*, o.order_date::text AS order_date, o.delivery_date::text AS delivery_date, o.shipment_date::text AS shipment_date,
                    sup.name AS supplier_name, sup.payment_terms_days AS supplier_terms_days,
                    (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id)::int AS item_count
               FROM orders o
               LEFT JOIN suppliers sup ON sup.id = o.supplier_id
              WHERE o.salon_id = $1 ${opts.includeDrafts === false ? `AND o.status <> 'draft'` : ""}
              ORDER BY o.created_at DESC`,
            [salonId],
        );
        if (!orders.length) return { data: [], total: 0 };

        // Only orders that were received (fully or partly) have a purchase, so only their suppliers need the payment calculation.
        const supplierIds = [...new Set(orders.map((o) => o.supplier_id).filter(Boolean))] as string[];
        const [{ rows: purchases }, { rows: payments }] = await Promise.all([
            pool.query(
                `SELECT id, supplier_id, order_id, total_amount, purchase_date::text AS purchase_date FROM purchases
                  WHERE salon_id = $1 AND supplier_id = ANY($2::uuid[])
                  ORDER BY purchase_date ASC, created_at ASC`,
                [salonId, supplierIds],
            ),
            pool.query(
                `SELECT supplier_id, COALESCE(SUM(amount), 0)::float8 AS total_paid
                   FROM supplier_payments
                  WHERE salon_id = $1 AND supplier_id = ANY($2::uuid[])
                  GROUP BY supplier_id`,
                [salonId, supplierIds],
            ),
        ]);

        // Share each supplier's payments over that supplier's bills (same rule as everywhere: bills named in a payment first, then
        // oldest first), and add up what lands on each order.
        const totalPaid = new Map<string, number>(payments.map((p) => [p.supplier_id, Number(p.total_paid) || 0]));
        const earmarked = await loadAllocations(pool, salonId, supplierIds);
        const bySupplier = new Map<string, { id: string; total: number }[]>();
        for (const p of purchases) {
            bySupplier.set(p.supplier_id, [...(bySupplier.get(p.supplier_id) ?? []), { id: p.id, total: Number(p.total_amount) || 0 }]);
        }
        const paidByBill = new Map<string, number>();
        for (const [supplier, bills] of bySupplier) {
            allocatePayments(bills, totalPaid.get(supplier) ?? 0, earmarked).forEach((v, k) => paidByBill.set(k, v));
        }
        const byOrder = new Map<string, { amount_paid: number; billed_total: number; purchase_ids: string[]; first_bill_date: string | null }>();
        for (const p of purchases) {
            if (!p.order_id) continue;
            const sum = byOrder.get(p.order_id) ?? { amount_paid: 0, billed_total: 0, purchase_ids: [], first_bill_date: null };
            sum.amount_paid += paidByBill.get(p.id) ?? 0;
            sum.billed_total += Number(p.total_amount) || 0;
            sum.purchase_ids.push(p.id);
            // purchases come oldest first, so the first one seen is the earliest bill
            sum.first_bill_date = sum.first_bill_date ?? String(p.purchase_date).slice(0, 10);
            byOrder.set(p.order_id, sum);
        }

        const data = orders.map((order) => {
            const billing = byOrder.get(order.id);
            const totalPrice = Number(order.total_price) || 0;
            const billedTotal = billing ? Math.round(billing.billed_total * 100) / 100 : 0;
            // Same rules as getById: a received order is owed what was billed; otherwise the rest of the order is still to come.
            const payable = order.status === "received" && billing ? billedTotal : totalPrice;
            const paidAmount = Math.min(billing?.amount_paid ?? 0, payable);
            const pendingAmount = Math.max(0, money(payable - paidAmount));
            const billPaymentStatus = pendingAmount <= 0.5 ? "paid" : paidAmount > 0 ? "partial" : "unpaid";
            // Due = first bill's date + payment terms (the order's own, else the supplier's, else none). Nothing is due before a bill exists.
            const terms = Number(order.payment_terms_days ?? order.supplier_terms_days ?? 0) || 0;
            const dueDate = billing?.first_bill_date ? addDays(billing.first_bill_date, terms) : null;
            return {
                ...order, paid_amount: paidAmount, pending_amount: pendingAmount, bill_payment_status: billPaymentStatus,
                purchase_ids: billing?.purchase_ids ?? [], due_date: dueDate,
            };
        });
        return { data, total: data.length };
    },

    async getById(id: string, salonId: string): Promise<Order | null> {
        const { rows: orderRows } = await pool.query(
            // The three dates as the plain 'YYYY-MM-DD' they were saved as (these later columns replace the ones in o.*).
            `SELECT o.*, o.order_date::text AS order_date, o.delivery_date::text AS delivery_date, o.shipment_date::text AS shipment_date,
                    sup.name AS supplier_name
               FROM orders o
               LEFT JOIN suppliers sup ON sup.id = o.supplier_id
              WHERE o.id = $1 AND o.salon_id = $2`,
            [id, salonId],
        );
        if (!orderRows.length) return null;

        const { rows: itemRows } = await pool.query(
            `SELECT oi.*, oi.expiry_date::text AS expiry_date, p.name AS product_name
               FROM order_items oi
               JOIN products p ON p.id = oi.product_id
              WHERE oi.order_id = $1
              ORDER BY oi.created_at ASC`,
            [id],
        );

        const order = orderRows[0];

        // Bill/paid/pending — derived from the Purchase(s) created when this
        // order was received (order_id-linked), not stored on the order
        // itself. See purchasesRepository.getOrderPaymentSummary for the
        // known total_price-vs-total_amount (tax/discount) basis note.
        const billing = await purchasesRepository.getOrderPaymentSummary(id, order.supplier_id, salonId);
        const totalPrice = Number(order.total_price) || 0;
        const rawPaid = billing?.amount_paid ?? 0;
        // Until then the rest of the order is still to come. Damaged or rejected goods are never billed.
        const payable = order.status === "received" && billing ? billing.billed_total : totalPrice;
        const paidAmount = Math.min(rawPaid, payable);
        const pendingAmount = Math.max(0, money(payable - paidAmount));
        const billPaymentStatus = pendingAmount <= 0.5 ? "paid" : paidAmount > 0 ? "partial" : "unpaid";

        return {
            ...order,
            items: itemRows,
            paid_amount: paidAmount,
            pending_amount: pendingAmount,
            bill_payment_status: billPaymentStatus,
        };
    },

    /**
     * Records a delivery against this Order — the step the diagrammed flow
     * calls "Receive Against Order". The stock-in is the same code a standalone
     * Purchase uses. Supports partial receiving: each call only sends the
     * quantities that arrived THIS delivery; order_items.received_qty
     * accumulates across calls, and the order's status is derived from it.
     *
     * Everything (bill, stock, Stock Ledger, order lines, delivery history,
     * order status) is ONE transaction that starts by locking the order, so:
     *  - a failure anywhere saves nothing;
     *  - two receipts of one order take turns, and the second sees what the first
     *    received before it checks what is still pending;
     *  - `receipt_id` (saved as the delivery history row's id, its primary key)
     *    makes a repeat of the same request return the order without adding again.
     */
    async receive(orderId: string, data: ReceiveOrderDTO, salonId: string, createdBy: string): Promise<Order & {
        updatedProducts: Awaited<ReturnType<typeof purchasesRepository.create>>["updatedProducts"]; already_applied: boolean;
    }> {
        // The same line twice in one request would each pass the per-line
        // "remaining" check below yet together over-receive — reject it.
        const seenLines = new Set<string>();
        for (const line of data.items) {
            const key = line.order_item_id.toLowerCase();
            if (seenLines.has(key)) {
                throw new AppError(400, "Each order item may appear only once per receipt", "VALIDATION_ERROR");
            }
            seenLines.add(key);
        }
        // An app that sends no receipt_id is still protected against receiving more than was ordered.
        const receiptId = data.receipt_id?.toLowerCase() ?? randomUUID();
        const reused = () => new AppError(409, "This delivery was already saved with different quantities. Close the form and check the order's receiving history.", "RECEIPT_ID_REUSED");

        // What a delivery says arrived, in a form two requests can be compared by.
        const signature = (lines: { order_item_id: string | null; received_qty: unknown; damaged_qty?: unknown; rejected_qty?: unknown }[]) =>
            lines
                .map((l) => [String(l.order_item_id).toLowerCase(), ...[l.received_qty, l.damaged_qty, l.rejected_qty].map((q) => Number(q ?? 0).toFixed(3))])
                .filter(([, ...q]) => q.some((v) => Number(v) > 0))
                .map((l) => l.join(":"))
                .sort()
                .join("|");

        const client = await pool.connect();
        let stockedIds: string[] = [];
        let alreadyApplied = false;
        try {
            await client.query("BEGIN");
            // Locked until commit. Another receipt, an edit, a cancel or a bill deletion for this order waits here.
            const { rows: orderRows } = await client.query(
                `SELECT id, status, supplier_id, shipping_cost FROM orders WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
                [orderId, salonId],
            );
            const order = orderRows[0];
            if (!order) throw new AppError(404, "Order not found", "ORDER_NOT_FOUND");

            // Checked before the status: repeating the delivery that completed the order is not "already received".
            const { rows: priorRows } = await client.query(
                `SELECT salon_id, order_id FROM order_receiving_log WHERE id = $1`,
                [receiptId],
            );
            if (priorRows.length) {
                const { rows: priorItems } = await client.query(
                    `SELECT order_item_id, product_id, received_qty, damaged_qty, rejected_qty FROM order_receiving_log_items WHERE log_id = $1`,
                    [receiptId],
                );
                if (priorRows[0].salon_id !== salonId || priorRows[0].order_id !== order.id || signature(priorItems) !== signature(data.items)) throw reused();
                alreadyApplied = true;
                stockedIds = [...new Set(priorItems.filter((i) => Number(i.received_qty) > 0).map((i) => i.product_id as string))];
            } else {
                if (order.status === "cancelled") throw new AppError(400, "Cannot receive a cancelled order", "ORDER_CANCELLED");
                if (order.status === "received") throw new AppError(400, "Order is already fully received", "ORDER_ALREADY_RECEIVED");

                // Read under the lock, so "remaining" includes every delivery saved before this one.
                const { rows: orderItems } = await client.query(
                    `SELECT oi.*, oi.expiry_date::text AS expiry_date, p.name AS product_name
                       FROM order_items oi
                       JOIN products p ON p.id = oi.product_id
                      WHERE oi.order_id = $1`,
                    [orderId],
                );
                const itemsById = new Map<string, any>(orderItems.map((i: any) => [i.id, i]));
                const purchaseItems: { product_id: string; quantity: number; purchase_price: number; tax_percent: number; line_total: number; expiry_date: string | null }[] = [];

                for (const line of data.items) {
                    const orderItem = itemsById.get(line.order_item_id.toLowerCase());
                    if (!orderItem) throw new AppError(400, `order_item_id ${line.order_item_id} does not belong to this order`, "VALIDATION_ERROR");
                    const damagedQty = line.damaged_qty ?? 0;
                    const rejectedQty = line.rejected_qty ?? 0;
                    const remaining = Number(orderItem.qty) - Number(orderItem.received_qty) - Number(orderItem.damaged_qty) - Number(orderItem.rejected_qty ?? 0);
                    if (line.received_qty + damagedQty + rejectedQty > remaining + 0.001) {
                        throw new AppError(400, `Cannot account for ${line.received_qty + damagedQty + rejectedQty} of "${orderItem.product_name ?? orderItem.product_id}" — only ${remaining} remaining on this order`, "VALIDATION_ERROR");
                    }
                    // Only the good units are ever stocked in — damaged ones are
                    // recorded on order_items below but never touch products.amount.
                    if (line.received_qty > 0) {
                        // The order's discount and tax apply to what arrives.
                        purchaseItems.push({ product_id: orderItem.product_id, quantity: line.received_qty, ...deliveryLine(orderItem, line.received_qty, line.unit_price), expiry_date: line.expiry_date ?? orderItem.expiry_date ?? null });
                        // A different cost accepted at delivery is saved on that order line and its totals.
                        if (line.unit_price !== undefined && Math.abs(line.unit_price - Number(orderItem.cost_price)) >= 0.005) {
                            const change = priceChange(orderItem, line.received_qty, line.unit_price);
                            await client.query(
                                `UPDATE order_items SET cost_price = $1, cost_wo_tax = $1, total_cost_wo_tax = total_cost_wo_tax + $2, total_tax = total_tax + $3 WHERE id = $4`,
                                [line.unit_price, change.preTax, change.tax, orderItem.id],
                            );
                            await client.query(`UPDATE orders SET total_price = total_price + $1 WHERE id = $2`, [money(change.preTax + change.tax), orderId]);
                        }
                    }
                }

                if (!purchaseItems.length && !data.items.some((l) => (l.damaged_qty ?? 0) > 0 || (l.rejected_qty ?? 0) > 0)) {
                    throw new AppError(400, "At least one item must have a received, damaged or rejected quantity > 0", "VALIDATION_ERROR");
                }

                // The actual stock-in, on this same transaction. Skipped when this
                // delivery is damaged/rejected-only (no good units to stock in).
                // Shipping is owed once: on the first bill of this order that has none yet.
                let shipping = purchaseItems.length ? Number(order.shipping_cost) || 0 : 0;
                if (shipping > 0) {
                    const { rows: billed } = await client.query(
                        `SELECT 1 FROM purchases p WHERE p.order_id = $1
                            AND p.total_amount - (SELECT COALESCE(SUM(total_price), 0) FROM purchase_items WHERE purchase_id = p.id) > 0.005 LIMIT 1`,
                        [orderId],
                    );
                    if (billed.length) shipping = 0;
                }
                const purchaseResult = purchaseItems.length
                    ? await purchasesRepository.createInTransaction(
                        client,
                        { supplier_id: order.supplier_id, purchase_date: data.purchase_date, order_id: orderId, received_by_staff_id: data.received_by_staff_id ?? null, shipping_amount: shipping, items: purchaseItems },
                        salonId,
                        createdBy,
                    )
                    : null;
                stockedIds = purchaseResult?.productIds ?? [];

                // Prices and stock type accepted at delivery, saved with it (one transaction, one request).
                for (const line of data.items) {
                    if (!(line.received_qty > 0)) continue;
                    const orderItem = itemsById.get(line.order_item_id.toLowerCase())!;
                    const sets: string[] = [];
                    const vals: unknown[] = [];
                    if (line.unit_price !== undefined && line.unit_price > 0) { vals.push(line.unit_price); sets.push(`supply_price = $${vals.length}`); }
                    if (line.retail_price !== undefined && line.retail_price !== null) { vals.push(line.retail_price); sets.push(`retail_price = $${vals.length}`); }
                    if (line.product_type) { vals.push(line.product_type); sets.push(`product_type = $${vals.length}`); }
                    if (sets.length) {
                        vals.push(orderItem.product_id, salonId);
                        await client.query(`UPDATE products SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $${vals.length - 1} AND salon_id = $${vals.length}`, vals);
                    }
                    if (line.unit_price !== undefined && line.unit_price > 0) {
                        await client.query(
                            `UPDATE product_suppliers SET price = $1, updated_at = NOW() WHERE product_id = $2 AND supplier_id = $3 AND salon_id = $4`,
                            [line.unit_price, orderItem.product_id, order.supplier_id, salonId],
                        );
                    }
                }

                // History entry for this delivery (one row per Receive click).
                await client.query(
                    `INSERT INTO order_receiving_log (id, salon_id, order_id, purchase_id, received_by, notes, created_by)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                    [receiptId, salonId, orderId, purchaseResult?.purchase?.id ?? null, data.received_by_staff_id ?? null, data.notes?.trim() || null, createdBy],
                );

                for (const line of data.items) {
                    const damagedQty = line.damaged_qty ?? 0;
                    const rejectedQty = line.rejected_qty ?? 0;
                    if (line.received_qty <= 0 && damagedQty <= 0 && rejectedQty <= 0) continue;
                    await client.query(
                        `UPDATE order_items
                            SET received_qty = received_qty + $1, damaged_qty = damaged_qty + $2, rejected_qty = rejected_qty + $3,
                                verified_qty = GREATEST(verified_qty, received_qty + $1),
                                verified_damaged_qty = GREATEST(verified_damaged_qty, damaged_qty + $2)
                          WHERE id = $4`,
                        [line.received_qty, damagedQty, rejectedQty, line.order_item_id],
                    );
                    const orderItem = itemsById.get(line.order_item_id.toLowerCase())!;
                    await client.query(
                        `INSERT INTO order_receiving_log_items (log_id, order_item_id, product_id, product_name, received_qty, damaged_qty, rejected_qty)
                         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                        [receiptId, line.order_item_id, orderItem.product_id, orderItem.product_name ?? null, line.received_qty, damagedQty, rejectedQty],
                    );
                }
                const { rows: refreshedItems } = await client.query(
                    `SELECT qty, received_qty, damaged_qty, rejected_qty FROM order_items WHERE order_id = $1`,
                    [orderId],
                );
                const accounted = (r: any) => Number(r.received_qty) + Number(r.damaged_qty) + Number(r.rejected_qty);
                const fullyReceived = refreshedItems.every((r) => accounted(r) >= Number(r.qty) - 0.001);
                const anyReceived = refreshedItems.some((r) => accounted(r) > 0);
                const newStatus = fullyReceived ? "received" : anyReceived ? "partially_received" : order.status;
                await client.query(`UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2`, [newStatus, orderId]);
            }
            await client.query("COMMIT");
        } catch (err: any) {
            await client.query("ROLLBACK");
            // The same receipt_id sent for two different orders at once: the primary key lets only one through.
            if (err?.code === "23505" && err?.constraint === "order_receiving_log_pkey") throw reused();
            throw err;
        } finally {
            client.release();
        }

        // The product rows come back so the screen can patch Product Inventory in place.
        const updatedProducts = !stockedIds.length ? []
            : alreadyApplied
                ? await productInventoryRepository.getRowsByProductIds(stockedIds, salonId)
                : await purchasesRepository.afterStockAdded(stockedIds, salonId);
        return { ...(await this.getById(orderId, salonId))!, updatedProducts, already_applied: alreadyApplied };
    },

    /** Receiving history for one order: one entry per delivery, oldest first, with its per-line split. */
    async listReceipts(orderId: string, salonId: string) {
        const { rows: logs } = await pool.query(
            `SELECT l.id, l.purchase_id, l.notes, l.created_at, l.received_by,
                    NULLIF(TRIM(CONCAT(s.first_name, ' ', COALESCE(s.last_name, ''))), '') AS received_by_name, pu.purchase_number
               FROM order_receiving_log l
               LEFT JOIN staff s ON s.id = l.received_by
               LEFT JOIN purchases pu ON pu.id = l.purchase_id
              WHERE l.order_id = $1 AND l.salon_id = $2
              ORDER BY l.created_at ASC`,
            [orderId, salonId],
        );
        if (!logs.length) return [];
        const { rows: lines } = await pool.query(
            `SELECT log_id, order_item_id, product_id, product_name, received_qty, damaged_qty, rejected_qty
               FROM order_receiving_log_items WHERE log_id = ANY($1::uuid[])`,
            [logs.map((l) => l.id)],
        );
        return logs.map((l) => ({ ...l, items: lines.filter((i) => i.log_id === l.id) }));
    },

    /**
     * Records what actually arrived on the Verify Order tab
     * (verified_qty/verified_damaged_qty per line) — WITHOUT moving stock
     * and WITHOUT touching order.status. Deliberately the record-only
     * counterpart to receive() above; actually adding stock (and advancing
     * status to partially_received/received) happens in exactly one place:
     * Product Inventory → Record Purchase → pick this supplier's open order
     * (still calls receive(), which reads received_qty/damaged_qty — NOT
     * these columns — so verifying here can never block or double-count
     * against that separate step).
     */
    async verify(orderId: string, data: ReceiveOrderDTO, salonId: string): Promise<Order> {
        if (new Set(data.items.map((l) => l.order_item_id.toLowerCase())).size !== data.items.length) {
            throw new AppError(400, "Each order item may appear only once", "VALIDATION_ERROR");
        }
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            // Two counts of one order take turns: the second sees what the first saved.
            const { rows: orders } = await client.query(`SELECT status FROM orders WHERE id = $1 AND salon_id = $2 FOR UPDATE`, [orderId, salonId]);
            if (!orders.length) throw new AppError(404, "Order not found", "ORDER_NOT_FOUND");
            if (orders[0].status === "cancelled") throw new AppError(400, "Cannot verify a cancelled order", "ORDER_CANCELLED");
            const { rows: items } = await client.query(
                `SELECT oi.*, p.name AS product_name FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = $1`,
                [orderId],
            );
            const itemsById = new Map<string, any>(items.map((i: any) => [i.id, i]));
            let hasAny = false;
            for (const line of data.items) {
                const item = itemsById.get(line.order_item_id.toLowerCase());
                if (!item) throw new AppError(400, `order_item_id ${line.order_item_id} does not belong to this order`, "VALIDATION_ERROR");
                const damaged = line.damaged_qty ?? 0;
                // Already accounted for: whichever of counting and receiving has got further.
                const done = Math.max(
                    Number(item.verified_qty) + Number(item.verified_damaged_qty),
                    Number(item.received_qty) + Number(item.damaged_qty) + Number(item.rejected_qty ?? 0),
                );
                const remaining = Number(item.qty) - done;
                if (line.received_qty + damaged > remaining + 0.001) {
                    throw new AppError(400, `Cannot account for ${line.received_qty + damaged} of "${item.product_name ?? item.product_id}" — only ${Math.max(0, remaining)} still unverified on this order`, "VALIDATION_ERROR");
                }
                if (line.received_qty <= 0 && damaged <= 0) continue;
                hasAny = true;
                await client.query(
                    `UPDATE order_items SET verified_qty = verified_qty + $1, verified_damaged_qty = verified_damaged_qty + $2 WHERE id = $3`,
                    [line.received_qty, damaged, item.id],
                );
            }
            if (!hasAny) throw new AppError(400, "At least one item must have a received or damaged quantity > 0", "VALIDATION_ERROR");
            await client.query("COMMIT");
        } catch (err) {
            await client.query("ROLLBACK");
            throw err;
        } finally {
            client.release();
        }
        return (await this.getById(orderId, salonId))!;
    },

    async cancel(orderId: string, salonId: string): Promise<Order> {
        const order = await this.getById(orderId, salonId);
        if (!order) throw new AppError(404, "Order not found", "ORDER_NOT_FOUND");
        if (order.status === "received" || order.status === "partially_received") {
            throw new AppError(400, "Cannot cancel an order that has already been received against", "ORDER_ALREADY_RECEIVED");
        }
        // Checked again in the UPDATE itself: it waits for a delivery being saved right now, then sees its new status.
        const { rowCount } = await pool.query(
            `UPDATE orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND salon_id = $2 AND status NOT IN ('received', 'partially_received')`,
            [orderId, salonId],
        );
        if (!rowCount) throw new AppError(400, "Cannot cancel an order that has already been received against", "ORDER_ALREADY_RECEIVED");
        return (await this.getById(orderId, salonId))!;
    },

    // Draft → Ordered ("sent"). Nothing else about the order changes — a
    // draft never touched stock/the ledger (see receive() for the only
    // thing that does), so this is a plain status flip, not a re-create.
    async place(orderId: string, salonId: string): Promise<Order> {
        const order = await this.getById(orderId, salonId);
        if (!order) throw new AppError(404, "Order not found", "ORDER_NOT_FOUND");
        if (order.status !== "draft") {
            throw new AppError(400, "Only a draft order can be placed", "ORDER_NOT_DRAFT");
        }
        const { rowCount } = await pool.query(`UPDATE orders SET status = 'sent', updated_at = NOW() WHERE id = $1 AND salon_id = $2 AND status = 'draft'`, [orderId, salonId]);
        if (!rowCount) throw new AppError(400, "Only a draft order can be placed", "ORDER_NOT_DRAFT");
        return (await this.getById(orderId, salonId))!;
    },

    // "Confirm Order" on a Verify-eligible ("sent") order — doesn't touch
    // status or stock, just timestamps that verification has begun so the
    // order shows on the Verify Order list (see list()'s status filter)
    // before any items have actually been received yet.
    async startVerification(orderId: string, salonId: string): Promise<Order> {
        const order = await this.getById(orderId, salonId);
        if (!order) throw new AppError(404, "Order not found", "ORDER_NOT_FOUND");
        if (order.status !== "sent") {
            throw new AppError(400, "Only an Ordered order can be moved to verification", "ORDER_NOT_SENT");
        }
        await pool.query(
            `UPDATE orders SET verification_started_at = NOW(), updated_at = NOW() WHERE id = $1 AND salon_id = $2`,
            [orderId, salonId],
        );
        return (await this.getById(orderId, salonId))!;
    },

    async listSignatures(salonId: string): Promise<OrderSignature[]> {
        const { rows } = await pool.query(
            `SELECT * FROM order_signatures WHERE salon_id = $1 ORDER BY created_at DESC`,
            [salonId],
        );
        return rows;
    },

    async addSignature(salonId: string, url: string, createdBy: string): Promise<OrderSignature> {
        const { rows } = await pool.query(
            `INSERT INTO order_signatures (salon_id, url, created_by) VALUES ($1, $2, $3) RETURNING *`,
            [salonId, url, createdBy],
        );
        return rows[0];
    },

    // Orders are a document only (no stock/movement rows to unwind — see the
    // "no stock movement" note atop create()), so deleting one is a plain
    // row delete; order_items cascades via its FK to orders.
    async delete(id: string, salonId: string): Promise<boolean> {
        // An order with anything received is a record of real stock and bills. Checked inside the DELETE, so a delivery
        // arriving at the same moment can't be lost.
        const { rowCount } = await pool.query(
            `DELETE FROM orders o WHERE o.id = $1 AND o.salon_id = $2 AND o.status NOT IN ('partially_received', 'received')
                AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id
                                 AND (COALESCE(i.received_qty, 0) > 0 OR COALESCE(i.damaged_qty, 0) > 0 OR COALESCE(i.rejected_qty, 0) > 0))`,
            [id, salonId],
        );
        if (rowCount) return true;
        const { rows } = await pool.query(`SELECT 1 FROM orders WHERE id = $1 AND salon_id = $2`, [id, salonId]);
        if (rows.length) throw new AppError(409, "Stock has been received on this order, so it can't be deleted.", "ORDER_HAS_RECEIPTS");
        return false;
    },
};
