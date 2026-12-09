// ============================================================
// SalonOx — Inventory Alert Notifications
// ============================================================
// Central place that decides whether a product's current stock/expiry state
// should raise, refresh, or resolve a low_stock / out_of_stock /
// expiring_soon / expired notification. Every stock-mutating call site
// (sales, purchases, adjustments, audits, consumable usage, stocktakes)
// fires checkAndNotify() AFTER its own transaction commits — this never
// runs inside another writer's transaction, so an alert-check failure can
// never roll back a real stock change. Also driven by the nightly
// expiry-alerts sweep for the pure time-based statuses (expiring_soon,
// expired), since those can newly trigger with no stock mutation at all.
//
// Status formula mirrors product-inventory.repository.ts's STOCK_IN_PACKS /
// status CASE exactly — same "low stock" and "expiring soon" definitions
// the Product Inventory page already shows, so a notification always agrees
// with what the page displays for that product.

import pool from "../../config/database";
import logger from "../../config/logger";
import { alertUnitSizeSql, lowStockThreshold } from "./low-stock.sql";
import { notificationsService } from "../notifications/notifications.service";
import { notificationsRepository } from "../notifications/notifications.repository";
import { numberLocale, getSalonCurrency } from "../../config/currency";
import { salonTranslator, type Translator } from "../../config/i18n";

export type InventoryAlertStatus = "low_stock" | "out_of_stock" | "expiring_soon" | "expired";

const EXPIRY_WARNING_DAYS = 30;

interface AlertCandidateRow {
  id: string;
  salon_id: string;
  name: string;
  amount: number;
  qty_alert: number | null;
  qty_alert_unit_size: number | null;
  bottle_size: number | null;
  measure_unit: string | null;
  expiry_date: string | null;
  branch_id: string | null;
}

// The date that matters: the next batch still to expire, else the latest batch (all gone by), else the product's own.
const EXPIRY_SQL = `COALESCE(
              (SELECT MIN(pi.expiry_date) FROM purchase_items pi WHERE pi.product_id = p.id AND pi.expiry_date >= CURRENT_DATE),
              (SELECT MAX(pi.expiry_date) FROM purchase_items pi WHERE pi.product_id = p.id),
              p.expiry_date)`;

// One row per candidate product, with the same low_stock/expiry math as
// the Product Inventory list — plus a best-effort branch_id (most recent
// stock_movements row for the product, falling back to the salon's main
// branch) purely so the notification can carry a branch for the frontend's
// click-through; it plays no part in the status calculation itself, since
// products.amount is a single salon-wide figure, not per-branch.
async function fetchCandidates(productIds: string[], salonId: string): Promise<AlertCandidateRow[]> {
  if (!productIds.length) return [];
  const { rows } = await pool.query<AlertCandidateRow>(
    `SELECT p.id, p.salon_id, p.name,
            COALESCE(p.amount, 0)::float8 AS amount,
            p.qty_alert, ${alertUnitSizeSql("p")}::float8 AS qty_alert_unit_size, p.bottle_size, p.measure_unit, (${EXPIRY_SQL})::text AS expiry_date,
            (
              SELECT sm.branch_id FROM stock_movements sm
               WHERE sm.product_id = p.id
               ORDER BY sm.created_at DESC LIMIT 1
            ) AS branch_id
       FROM products p
      WHERE p.id = ANY($1::uuid[]) AND p.salon_id = $2 AND p.is_active = true`,
    [productIds, salonId]
  );
  return rows;
}

// 880 -> "880", 0.25 -> "0.25", 12000 -> "12,000" (no trailing zeros, grouped the way the salon's currency country groups)
function fmtQty(n: number, currency?: string | null): string {
  return Number(n.toFixed(2)).toLocaleString(numberLocale(currency), { maximumFractionDigits: 2 });
}

// What is actually left, in the product's own unit, with the bottle count beside it for
// bottle-sized consumables: "880 ml left (about 9 bottles)" - never just a bottle count,
// since a part-used bottle (9 x 80 ml left in the last one) is still stock that has gone.
function describeRemaining(row: AlertCandidateRow, currency: string, t: Translator): string {
  const unit = (row.measure_unit ?? "").trim();
  const bottleSize = Number(row.bottle_size) || 0;
  const amount = `${fmtQty(row.amount, currency)}${unit ? ` ${unit}` : ""}`;
  if (bottleSize <= 0) return t("notify.inventory.left", { amount });
  const bottles = Math.ceil(row.amount / bottleSize);
  return t(bottles === 1 ? "notify.inventory.leftBottle" : "notify.inventory.leftBottles", { amount, n: bottles });
}

function describeThreshold(row: AlertCandidateRow, currency: string): string {
  const unit = (row.measure_unit ?? "").trim();
  const t = lowStockThreshold(row) ?? 0;
  return `${fmtQty(t, currency)}${unit ? ` ${unit}` : ""}`;
}

function deriveStatus(row: AlertCandidateRow): InventoryAlertStatus | null {
  if (row.amount <= 0) return "out_of_stock";

  // Low = stock at/below Product Quantity × Unit Size, in base units (see low-stock.sql.ts).
  const threshold = lowStockThreshold(row);
  if (threshold != null && row.amount <= threshold) {
    return "low_stock";
  }

  if (row.expiry_date) {
    const expiry = new Date(row.expiry_date);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const daysLeft = Math.floor((expiry.getTime() - today.getTime()) / 86_400_000);
    if (daysLeft < 0) return "expired";
    if (daysLeft <= EXPIRY_WARNING_DAYS) return "expiring_soon";
  }

  return null;
}

/** The expiry date as shown in notifications: dd-MM-yyyy (the database gives yyyy-mm-dd). Anything else is shown as it came. */
export function formatExpiryDate(date: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date ?? ""));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(date ?? "");
}

function buildNotificationCopy(row: AlertCandidateRow, status: InventoryAlertStatus, currency: string, t: Translator): { title: string; body: string } {
  switch (status) {
    case "out_of_stock":
      return {
        title: t("notify.inventory.outOfStock.title"),
        body: t("notify.inventory.outOfStock.body", { name: row.name }),
      };
    case "low_stock":
      return {
        title: t("notify.inventory.low.title"),
        body: t("notify.inventory.low.body", { name: row.name, remaining: describeRemaining(row, currency, t), threshold: describeThreshold(row, currency) }),
      };
    case "expired": {
      return { title: t("notify.inventory.expired.title"), body: t("notify.inventory.expired.body", { name: row.name, date: formatExpiryDate(row.expiry_date) }) };
    }
    case "expiring_soon": {
      const expiry = new Date(row.expiry_date as string);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const daysLeft = Math.max(0, Math.floor((expiry.getTime() - today.getTime()) / 86_400_000));
      return {
        title: t("notify.inventory.expiring.title"),
        body: t(daysLeft === 1 ? "notify.inventory.expiringOne" : "notify.inventory.expiringMany", { name: row.name, date: formatExpiryDate(row.expiry_date), days: daysLeft }),
      };
    }
  }
}

async function checkOne(row: AlertCandidateRow): Promise<void> {
  const status = deriveStatus(row);

  // Close out any active alert whose status no longer applies (stock
  // replenished above threshold, expired batch written off, etc). If a
  // status still applies it's left alone here — the create-or-refresh step
  // below decides whether it needs a body/title update.
  await notificationsRepository.resolveActiveAlertsExcept(row.id, status ? [status] : []);

  if (!status) return;

  const existing = await notificationsRepository.findActiveAlert(row.id, status);
  const { title, body } = buildNotificationCopy(row, status, await getSalonCurrency(row.salon_id), await salonTranslator(row.salon_id));

  if (existing) {
    // Same ongoing alert — refresh copy (e.g. stock count changed but is
    // still under threshold) without spamming a second notification/toast.
    if (existing.title !== title || existing.body !== body) {
      await notificationsRepository.touchAlert(existing.id, { title, body });
    }
    return;
  }

  await notificationsService.create({
    salon_id: row.salon_id,
    type: "warning",
    title,
    body,
    event_key: "inventoryAlert",
    product_id: row.id,
    branch_id: row.branch_id ?? undefined,
    alert_status: status,
  });
}

export const inventoryAlertsService = {
  // Fire-and-forget from every stock-mutation call site, after commit.
  // Never throws — a failed alert check must never surface as a failure of
  // the sale/purchase/adjustment that triggered it.
  async checkAndNotify(productIds: string[], salonId: string): Promise<void> {
    const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
    if (!uniqueIds.length) return;
    try {
      const candidates = await fetchCandidates(uniqueIds, salonId);
      for (const row of candidates) {
        await checkOne(row).catch((err) =>
          logger.warn("[INVENTORY-ALERTS] failed to check product", { productId: row.id, message: err?.message })
        );
      }
    } catch (err: any) {
      logger.warn("[INVENTORY-ALERTS] checkAndNotify failed", { salonId, message: err?.message });
    }
  },

  // Driven by the nightly sweep — scans every active product with an
  // expiry_date across all salons, since expiring_soon/expired can newly
  // trigger purely from the passage of time with no stock mutation at all.
  async sweepExpiring(): Promise<void> {
    const { rows } = await pool.query<AlertCandidateRow>(
      `SELECT p.id, p.salon_id, p.name,
              COALESCE(p.amount, 0)::float8 AS amount,
              p.qty_alert, ${alertUnitSizeSql("p")}::float8 AS qty_alert_unit_size, p.bottle_size, p.measure_unit, (${EXPIRY_SQL})::text AS expiry_date,
              (
                SELECT sm.branch_id FROM stock_movements sm
                 WHERE sm.product_id = p.id
                 ORDER BY sm.created_at DESC LIMIT 1
              ) AS branch_id
         FROM products p
        WHERE p.is_active = true
          AND (${EXPIRY_SQL}) <= CURRENT_DATE + INTERVAL '${EXPIRY_WARNING_DAYS} days'`
    );
    for (const row of rows) {
      await checkOne(row).catch((err) =>
        logger.warn("[INVENTORY-ALERTS] sweep failed for product", { productId: row.id, message: err?.message })
      );
    }
  },
};
