import { PoolClient } from "pg";
import pool from "../../config/database";
import { AppError } from "../../middleware/error.middleware";
import {
  InventoryShortfall,
  InventoryTransactionItem,
  InventoryTransactionParams,
} from "./inventory-transactions.types";
import { inventoryAlertsService } from "./inventory-alerts.service";
import { stockQty, writeStockLedger } from "./stock-ledger.write";
import { returnableOnReduce, serviceRowUsage, setDeductedQty, shareDeducted, tracksDeductedQty } from "./usage-stock";

const REASON_LABEL: Record<InventoryTransactionParams["reason"], string> = {
  consumable_usage: "Consumable usage",
  adjustment: "Adjustment",
};

const buildNote = (params: InventoryTransactionParams): string => {
  const label = REASON_LABEL[params.reason];
  return params.referenceId
    ? `${label} (${params.referenceType}, ref ${params.referenceId})`
    : `${label} (${params.referenceType})`;
};

const aggregateByProduct = (items: InventoryTransactionItem[]): Map<string, number> => {
  const totals = new Map<string, number>();
  for (const item of items) {
    totals.set(item.product_id, (totals.get(item.product_id) ?? 0) + Number(item.qty));
  }
  return totals;
};

async function applyMovement(
  params: InventoryTransactionParams,
  direction: "deduct" | "return",
  externalClient?: PoolClient
): Promise<void> {
  const { reason, items, salonId, branchId, referenceId, userId, allowNegative = false, occurredAt } = params;
  if (!items.length) return;

  const client = externalClient ?? (await pool.connect());
  const managesOwnTransaction = !externalClient;

  try {
    if (managesOwnTransaction) await client.query("BEGIN");

    // Lock + read each distinct product once, aggregating the quantity
    // needed across all items for that product — a single appointment can
    // have two service rows both consuming the same product.
    const totals = aggregateByProduct(items);
    const productInfo = new Map<string, { name: string; amount: number }>();
    for (const productId of totals.keys()) {
      const { rows } = await client.query(
        `SELECT name, amount FROM products WHERE id = $1 AND salon_id = $2 FOR UPDATE`,
        [productId, salonId]
      );
      if (!rows.length) continue; // unknown/foreign product — skip silently, same convention as the manual consumable-usage endpoint
      productInfo.set(productId, { name: rows[0].name, amount: Number(rows[0].amount) || 0 });
    }

    if (direction === "deduct" && !allowNegative) {
      const shortfalls: InventoryShortfall[] = [];
      for (const [productId, required] of totals) {
        const info = productInfo.get(productId);
        if (!info) continue;
        if (required > info.amount) {
          shortfalls.push({
            product_id: productId,
            product_name: info.name,
            available: info.amount,
            required,
            short_by: Number((required - info.amount).toFixed(3)),
          });
        }
      }
      if (shortfalls.length) {
        const summary = shortfalls
          .map((s) => `${s.product_name} (need ${s.required}, have ${s.available})`)
          .join("; ");
        throw new AppError(400, `Insufficient stock: ${summary}`, "INSUFFICIENT_STOCK", { shortfalls });
      }
    }

    const isUsage = reason === "consumable_usage";
    const tracked = isUsage && (await tracksDeductedQty(client));

    // Giving usage back (an appointment edit lowered it): only what really left stock can come back. A line asking for
    // 60 back may get 20, or nothing. Worked out here, with the products locked.
    const comesBack = new Map<InventoryTransactionItem, number>();
    if (isUsage && direction === "return") {
      for (const item of items) {
        const usage = referenceId
          ? await serviceRowUsage(client, salonId, referenceId, item.service_row_id ?? null, item.product_id)
          : { used: 0, held: 0 };
        comesBack.set(item, returnableOnReduce(usage, Number(item.qty)));
      }
    }
    const moving = comesBack.size ? aggregateByProduct(items.map((i) => ({ ...i, qty: comesBack.get(i) ?? 0 }))) : totals;
    const movedByProduct = new Map<string, number>(); // what really changed in stock

    // Apply the aggregated stock change: one products.amount update and one
    // stock_movements audit row per distinct product.
    for (const [productId, qty] of moving) {
      if (!productInfo.has(productId)) continue;
      const delta = direction === "deduct" ? -qty : qty;
      // Stops at zero. LEAST keeps stock that is ALREADY below zero where it is: a deduction must never raise it.
      const { rows: changed } = await client.query(
        `UPDATE products SET amount = GREATEST(amount + $1, LEAST(amount, 0)), updated_at = NOW() WHERE id = $2 RETURNING amount`,
        [delta, productId]
      );
      // The ledger gets what really moved: stock never goes below 0, so it can be less than what was asked for.
      const balanceAfter = Number(changed[0].amount) || 0;
      const moved = stockQty(Math.abs(balanceAfter - productInfo.get(productId)!.amount));
      movedByProduct.set(productId, moved);
      await writeStockLedger(client, {
        salonId, productId, branchId,
        type: params.ledger?.type ?? (reason === "consumable_usage" ? (direction === "deduct" ? "usage" : "return") : (direction === "deduct" ? "adjustment_out" : "adjustment_in")),
        quantity: balanceAfter - productInfo.get(productId)!.amount,
        balanceAfter,
        reference: params.referenceType === "revert" ? "Usage reverted" : params.referenceType === "manual" ? "Consumable adjustment" : "Appointment",
        reason: params.ledger?.reason ?? null,
        notes: buildNote(params),
        createdBy: userId,
        occurredAt,
      });
      if (moved > 0) await client.query(
        `INSERT INTO stock_movements (branch_id, product_id, movement_type, quantity, notes, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, NOW()))`,
        // The chosen reason is part of the note: Product Inventory's stock history shows this column.
        [branchId, productId, direction === "deduct" ? "out" : "in", moved, [params.ledger?.reason, buildNote(params)].filter(Boolean).join(" · "), userId, occurredAt ?? null]
      );
    }

    // ...but one consumable_usage ledger row PER ORIGINAL ITEM (not
    // aggregated), so two service rows sharing a product stay separately
    // auditable/reversible by service_row_id.
    if (reason === "consumable_usage") {
      // What each line really moved. A deduction that ran short is shared among its lines in order.
      const actual = new Map<InventoryTransactionItem, number>(comesBack);
      if (direction === "deduct") {
        for (const [productId, moved] of movedByProduct) {
          const lines = items.filter((i) => i.product_id === productId);
          shareDeducted(lines.map((i) => Number(i.qty)), moved).forEach((share, n) => actual.set(lines[n], share));
        }
      }
      for (const item of items) {
        if (!productInfo.has(item.product_id)) continue;
        const { rows: inserted } = await client.query(
          `INSERT INTO consumable_usage
             (salon_id, branch_id, product_id, booking_id, qty, unit, used_by, service_row_id, service_id, direction, source, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, COALESCE($12::timestamptz, NOW())) RETURNING id`,
          [
            salonId, branchId, item.product_id, referenceId ?? null, item.qty,
            item.unit ?? null, userId, item.service_row_id ?? null, item.service_id ?? null,
            direction, params.referenceType, occurredAt ?? null,
          ]
        );
        if (tracked) await setDeductedQty(client, inserted[0]?.id, actual.get(item) ?? 0);
      }
    }

    if (managesOwnTransaction) await client.query("COMMIT");
  } catch (err) {
    if (managesOwnTransaction) await client.query("ROLLBACK");
    throw err;
  } finally {
    if (managesOwnTransaction) client.release();
  }
}

export const inventoryTransactionsRepository = {
  // Read-only pre-check so callers can fail fast (e.g. before writing a
  // payment row) with a friendly, named-shortfall error. NOT a substitute
  // for the row-locked re-check inside deduct() itself, which closes the
  // race between this check and the actual write.
  async validateAvailability(items: InventoryTransactionItem[], salonId: string): Promise<InventoryShortfall[]> {
    const totals = aggregateByProduct(items);
    if (!totals.size) return [];

    const { rows } = await pool.query(
      `SELECT id, name, amount FROM products WHERE id = ANY($1::uuid[]) AND salon_id = $2`,
      [[...totals.keys()], salonId]
    );

    const shortfalls: InventoryShortfall[] = [];
    for (const [productId, required] of totals) {
      const product = rows.find((r: any) => r.id === productId);
      const available = Number(product?.amount ?? 0);
      if (required > available) {
        shortfalls.push({
          product_id: productId,
          product_name: product?.name ?? "Unknown product",
          available,
          required,
          short_by: Number((required - available).toFixed(3)),
        });
      }
    }
    return shortfalls;
  },

  // Low-stock alerts are evaluated from a SEPARATE database connection, so they can
  // only see this change once it is committed. When this call owns its transaction
  // (no client passed) it has committed by the time applyMovement returns, so the
  // check runs right here. When the caller passed its OWN open transaction (the
  // appointment-payment path), the change is still uncommitted: checking now read the
  // OLD stock, so a consumable that had just dropped below its alert level never
  // raised one - and nothing checked again after the commit. In that case the caller
  // must run inventoryAlertsService.checkAndNotify(...) itself AFTER its COMMIT.
  async deduct(params: InventoryTransactionParams, client?: PoolClient): Promise<void> {
    await applyMovement(params, "deduct", client);
    if (client) return;
    inventoryAlertsService
      .checkAndNotify(params.items.map((i) => i.product_id), params.salonId)
      .catch(() => { /* logged internally, never blocks the caller */ });
  },

  async restore(params: InventoryTransactionParams, client?: PoolClient): Promise<void> {
    await applyMovement(params, "return", client);
    if (client) return;   // same reason as deduct(): the caller re-checks after its COMMIT
    inventoryAlertsService
      .checkAndNotify(params.items.map((i) => i.product_id), params.salonId)
      .catch(() => { /* logged internally, never blocks the caller */ });
  },
};
