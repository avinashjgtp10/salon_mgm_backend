// Backend for the dedicated "Consumable Inventory" page — replaces Stock
// Reconciliation's consumable-facing role with a purpose-built, inventory-
// first view. Reuses the same underlying data (products.amount as remaining
// volume, bottle_size for derived Stock Quantity, consumable_usage as the
// event ledger, service_consumables/appointment_service_consumables for the
// service relationship) rather than introducing a parallel data model.

export type ConsumableStatus = "healthy" | "low" | "out_of_stock" | "deactivated";

// Every filter below is multi-select (Jira-style filter panel on the
// Consumable Inventory page) — an array of 1+ values ORed together, absent/
// empty means "no restriction" for that field. Single-value equality is just
// the length-1 case of the same array param, so there's no separate scalar
// form left to support.
export type ConsumableListFilters = {
  search?: string;
  category_id?: string[];
  brand_id?: string[];
  supplier_id?: string[];
  status?: ConsumableStatus[];
  unit?: string[]; // measure_unit
  service_id?: string[]; // "assigned service" — reverse lookup via service_consumables
  product_type?: ("consumable" | "both")[];
  sort_by?: "newest" | "lowest_stock" | "most_used" | "a_z";
  page?: number;
  limit?: number;
};

export type ConsumableListRow = {
  product_id: string;
  name: string;
  brand_name: string | null;
  category_name: string | null;
  supplier_name: string | null;
  unit: string; // measure_unit
  unit_size: number | null; // bottle_size — null when this product doesn't use bottle-based tracking
  product_qty: number; // derived bottle count (== remaining_stock when unit_size is null)
  total_stock: number; // product_qty * unit_size (== remaining_stock when unit_size is null)
  remaining_stock: number; // products.amount — canonical remaining volume
  qty_alert: number | null;
  // Low Stock Alert = qty_alert (Product Quantity) × qty_alert_unit_size, in base units.
  qty_alert_unit_size: number | null;
  low_stock_threshold: number | null;
  used_today: number;
  used_this_month: number;
  assigned_services_count: number;
  // Latest consumable_usage.created_at for this product — null when it's
  // never actually been used (only configured on a recipe, never deducted).
  last_used_at: string | null;
  status: ConsumableStatus;
};

export type ConsumableListResponse = {
  data: ConsumableListRow[];
  total: number;
};

export type ConsumableKpis = {
  total_consumables: number;
  total_available_stock: number; // naive sum of remaining_stock across all consumables — mixed units, see repository note
  low_stock_items: number;
  out_of_stock_items: number;
  assigned_services: number; // COUNT(DISTINCT service_id) across service_consumables for this salon's consumables
};

export type AssignedServiceRow = { service_id: string; name: string; qty: number; unit: string | null };

export type UnitConversion = { id: string; unit_name: string; conversion_to_base: number };
export type UnitConversionInput = { unit_name: string; conversion_to_base: number };

export type RecentConsumptionRow = {
  date: string;
  service_name: string | null;
  staff_name: string | null;
  qty: number;
  direction: "deduct" | "return";
};

export type ConsumableUsageStats = {
  used_today: number;
  used_this_week: number;
  used_this_month: number;
  average_per_service: number;
  estimated_services_remaining: number | null; // null when there's no usage history to average from
};

export type ConsumableDetail = ConsumableListRow & {
  bottle_size: number | null;
  supply_price: number | null;
  measure_unit: string;
  is_active: boolean;
  usage_stats: ConsumableUsageStats;
  assigned_services: AssignedServiceRow[];
  recent_consumption: RecentConsumptionRow[];
  stock_timeline: { label: string; remaining: number }[];
  unit_conversions: UnitConversion[];
};

export type UsageHistoryFilters = {
  product_id?: string;
  service_id?: string;
  direction?: "deduct" | "return";
  from?: string; // ISO date
  to?: string; // ISO date
  page?: number;
  limit?: number;
};

export type UsageHistoryRow = {
  id: string;
  date: string;
  product_id: string;
  product_name: string;
  unit: string | null;
  service_name: string | null;
  staff_name: string | null;
  qty: number;
  direction: "deduct" | "return";
  source: string | null;
  /** Set on a deduction once it has been reverted. NULL = still revertable. */
  reverted_at: string | null;
  /** Set on a 'return' row that reverses a deduction — points at that deduction. */
  reverts_usage_id: string | null;
  /** products.amount at read time, for the revert confirmation dialog. */
  current_stock: number;
  can_revert: boolean;
  /** What reverting would really put back into stock. NULL when it can't be reverted. */
  restorable_qty: number | null;
};

export type UsageHistoryResponse = {
  data: UsageHistoryRow[];
  total: number;
};

export type AdjustStockReason = "purchase" | "damage" | "expired" | "manual_correction";

/** Every supported reason: how history shows it, and which way stock can move with it. */
export const ADJUST_STOCK_REASONS: Record<AdjustStockReason, { label: string; directions: ("increase" | "decrease")[] }> = {
  purchase: { label: "Purchase", directions: ["increase"] },
  damage: { label: "Damage", directions: ["decrease"] },
  expired: { label: "Expired", directions: ["decrease"] },
  manual_correction: { label: "Manual correction", directions: ["increase", "decrease"] },
};

export type AdjustStockBody = {
  direction: "increase" | "decrease";
  qty: number; // in the recipe/consumption unit (matches products.amount's unit)
  reason: AdjustStockReason;
  note?: string;
  branch_id?: string;
};
