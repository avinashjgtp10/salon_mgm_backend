import type { PoolClient } from "pg";
import pool from "../../config/database";
import { safeColumns } from "../../config/sql-columns";
import { CreateSalonBody, UpdateSalonBody, Salon } from "./salons.types";
import { invalidateSalonCurrency } from "../../config/currency";
import { invalidateSalonLanguage } from "../../config/language";

// The batched delete scripts below inline the salon id (a multi-statement
// query can't take bind parameters), so it must be a real UUID first.
function assertUuid(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error(`Invalid salon id: ${value}`);
  }
  return value;
}

// Tables that carry a salon_id column but have NO foreign key constraint to
// salons(id) — ON DELETE CASCADE never fires for these, so their rows would
// be silently orphaned (left behind, pointing at a salon that no longer
// exists) unless deleted explicitly here.
//
// This list was verified directly against the live schema on 2026-08-24 via
// information_schema.table_constraints / referential_constraints (every
// table with a salon_id column, cross-checked against every FK referencing
// salons(id)) — not just inferred from code. It is not something to trust
// blind forever though: it must be re-checked the same way whenever a new
// salon-scoped table is added, since a table added after this list was last
// verified will silently orphan data exactly like the ones below used to.
// Super Admin "Client Activity Management" history (meetings, training, activity, follow-up tasks, attachments, audit trail).
// Their salon_id FKs are ON DELETE RESTRICT (create_client_activity_management_tables.sql), so they block deleting the salon
// ("REFERENCED_ELSEWHERE ... client_followup_tasks"). They are removed only when the salon itself is deleted — Clear Data
// keeps this CRM history. Children first.
const SALON_DELETE_ONLY_TABLES = [
  "client_activity_attachments", "client_activity_audit_logs", "meeting_attendees", "client_meetings",
  "client_training_progress", "client_activity_logs", "client_followup_tasks",
];

const SALON_ORPHAN_RISK_TABLES = [
  // Confirmed on live DB: salon_id column present, NO FK to salons at all.
  "ai_agent_logs", "ai_customer_memory", "ai_token_usage", "appointments",
  "blocked_times", "bookings_archive", "bundles", "client_notes",
  "commission_earned", "commission_settlements", "commission_slabs",
  "ewallet_ledger", "invoices_archive", "memberships", "package_templates",
  "payroll_entries", "payroll_salary_advances", "product_brands",
  "purchases", "referral_ledger", "reward_points_ledger", "sales",
  "subscriptions", "tip_earned", "tip_settlements", "wa_automation_logs",
  "wa_automation_templates", "wa_messages", "wa_review_prompts",
  // These already cascade via FK today (delete_rule=CASCADE, confirmed live);
  // deleting them explicitly too is harmless and guards against that FK ever
  // being dropped/changed later.
  "invoices", "billing_subscriptions",
  // Found by diffing every table with a salon_id column against this list and
  // SALON_CLEAR_DATA_TABLES (dev DB, 2026-10-05): salon_id present, no FK to
  // salons, and no parent row that would cascade them away — so a deleted
  // salon left them behind. (digital_menu_services cascades from digital_menus.)
  // Deliberately NOT added: order_receipts / payroll_adjustments /
  // payroll_payments (already removed via their orders/staff/payroll_entries
  // parents), client_past_salon_records (cascades from clients, and a row may
  // describe another salon's client — not this salon's data to delete), and
  // salon_cleanup_log (audit trail of cleanups, kept on purpose).
  "digital_menus", "notification_channel_logs", "notification_channel_templates",
];

/**
 * Deletes a salon and every row scoped to it. Must be called with a
 * PoolClient already inside an open transaction (BEGIN) — the caller owns
 * commit/rollback so this can be combined with other operations (e.g.
 * deleting the owning user in the same transaction).
 *
 * `bundles` must be cleared before the final salon delete: bundles.category_id
 * -> service_categories is ON DELETE RESTRICT, and service_categories itself
 * cascades from salons, so a leftover bundle row would abort the whole delete.
 *
 * Tables in SALON_ORPHAN_RISK_TABLES are probed with to_regclass first so a
 * table that doesn't exist in a given environment (e.g. not yet migrated)
 * is skipped instead of throwing — the alternative (a hard failure mid-purge
 * on an unrelated missing table) is worse than skipping one that has nothing
 * to delete anyway.
 */
// ── Transaction history ──────────────────────────────────────────────────────────────────────────────────────────────────────
// Tables whose rows are the salon's financial or business history. A salon with ANY of these is never permanently deleted by Super
// Admin (it is archived instead: deactivated, logins disabled, hidden, data kept). Only a salon with none of them — an empty or test
// salon — can be purged. Tables a given database does not have are skipped.
const TRANSACTION_HISTORY_TABLES: { table: string; label: string; where?: string }[] = [
  { table: "sales", label: "Sales / bills" },
  { table: "payments", label: "Payments" },
  { table: "invoices", label: "Invoices" },
  { table: "invoices_archive", label: "Archived invoices" },
  { table: "appointments", label: "Appointments" },
  { table: "bookings", label: "Bookings" },
  { table: "purchases", label: "Purchases" },
  { table: "orders", label: "Purchase orders" },
  { table: "order_receipts", label: "Goods receipts" },
  { table: "supplier_payments", label: "Supplier payments" },
  { table: "cash_management", label: "Cash counter records" },
  { table: "cash_management_expenses", label: "Expenses" },
  { table: "payroll_entries", label: "Payroll" },
  { table: "payroll_salary_advances", label: "Salary advances" },
  { table: "commission_earned", label: "Commissions" },
  { table: "commission_settlements", label: "Commission settlements" },
  { table: "tip_earned", label: "Tips" },
  { table: "tip_settlements", label: "Tip settlements" },
  { table: "client_packages", label: "Packages sold" },
  { table: "client_memberships", label: "Memberships sold" },
  { table: "ewallet_ledger", label: "E-wallet entries" },
  { table: "subscription_invoices", label: "Subscription invoices" },
  { table: "subscription_upgrades", label: "Plan upgrades" },
  // Append-only by design (a database trigger rejects every delete), so a salon that has any can only be archived.
  { table: "asset_events", label: "Asset history" },
  // A free trial leaves no financial record; a subscription that went through Razorpay does.
  { table: "subscriptions", label: "Paid subscriptions", where: "COALESCE(is_trial, false) = false AND razorpay_subscription_id IS NOT NULL" },
];

/** Rows of financial / business history the salon has, by label (only non-zero entries), and their total. */
export async function salonTransactionHistory(
  client: PoolClient | typeof pool,
  salonId: string,
): Promise<{ counts: Record<string, number>; total: number }> {
  const id = assertUuid(salonId);
  const { rows: have } = await client.query(
    `SELECT table_name FROM information_schema.columns
     WHERE table_schema = 'public' AND column_name = 'salon_id' AND table_name = ANY($1::text[])`,
    [TRANSACTION_HISTORY_TABLES.map((t) => t.table)],
  );
  const present = new Set((have as { table_name: string }[]).map((r) => r.table_name));
  const parts = TRANSACTION_HISTORY_TABLES.filter((t) => present.has(t.table)).map(
    (t, i) => `SELECT ${i} AS i, COUNT(*)::int AS n FROM ${t.table} WHERE salon_id = '${id}'${t.where ? ` AND ${t.where}` : ""}`,
  );
  const counts: Record<string, number> = {};
  let total = 0;
  if (parts.length > 0) {
    const { rows } = await client.query(parts.join(" UNION ALL "));
    const used = TRANSACTION_HISTORY_TABLES.filter((t) => present.has(t.table));
    for (const r of rows as { i: number; n: number }[]) {
      if (r.n > 0) { counts[used[r.i].label] = r.n; total += r.n; }
    }
  }
  return { counts, total };
}

export async function purgeSalon(client: PoolClient, salonId: string): Promise<{ id: string } | null> {
  // Wipe the salon's data in the dependency-safe order first (children before
  // parents: stock_ledger/product_audit_items/supplier_payments before
  // products & suppliers, sales before sales_import_batches, pos_payment_*
  // before appointments/payments, ...). The final `DELETE FROM salons` below
  // cascades products/suppliers/etc. all at once, and any plain (NO ACTION)
  // FK pointing at them from a table that is NOT itself cascaded — e.g.
  // stock_ledger -> products/suppliers — aborts the whole delete with
  // "This can't be deleted — it's still in use by the stock ledger."
  // clearSalonData already encodes that ordering (and is what Super Admin's
  // "Clear Data" uses), so reuse it instead of keeping a second, shorter list.
  // It keeps the salons row, which is removed at the bottom of this function.
  await clearSalonData(client, salonId);

  // roles.salon_id / permission_audit_log.salon_id both reference salons(id)
  // with NO ON DELETE CASCADE (confirmed in create_permissions_system_tables.sql
  // — unlike the true no-FK tables in SALON_ORPHAN_RISK_TABLES above, these
  // DO have a real FK, it's just not a cascading one), so leaving them for
  // the final DELETE FROM salons below throws a hard FK violation
  // (roles_salon_id_fkey) instead of silently orphaning anything. staff.role_id
  // -> roles(id) is the same story — also no cascade — so it has to be
  // nulled out before roles can be deleted (staff rows themselves still
  // exist here; they're only removed by the salons cascade further down).
  // role_permissions/staff_permission_overrides both cascade automatically
  // once their parent role/staff row goes, so nothing extra needed for those.
  //
  // One lookup for which of these tables exist (a table not yet migrated in
  // some environment is skipped, not a hard failure), then one batched script
  // — see clearSalonData for why per-table round trips are avoided.
  const wanted = [...SALON_ORPHAN_RISK_TABLES, ...SALON_DELETE_ONLY_TABLES, "roles", "permission_audit_log"];
  const { rows: present } = await client.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [wanted]
  );
  const existing = new Set((present as { table_name: string }[]).map((r) => r.table_name));
  const id = assertUuid(salonId);
  const stmts: string[] = [];
  for (const table of SALON_DELETE_ONLY_TABLES) {
    if (existing.has(table)) stmts.push(`DELETE FROM ${table} WHERE salon_id = '${id}'`);
  }
  for (const table of SALON_ORPHAN_RISK_TABLES) {
    if (existing.has(table)) stmts.push(`DELETE FROM ${table} WHERE salon_id = '${id}'`);
  }
  if (existing.has("roles")) stmts.push(`UPDATE staff SET role_id = NULL WHERE salon_id = '${id}'`);
  for (const table of ["roles", "permission_audit_log"]) {
    if (existing.has(table)) stmts.push(`DELETE FROM ${table} WHERE salon_id = '${id}'`);
  }
  if (stmts.length > 0) await client.query(stmts.join(";\n"));

  // Cascades everything else with a direct salon_id FK: staff, clients,
  // services, categories, salon_settings, bookings, packages, products,
  // payments, and more.
  const { rows } = await client.query(
    `DELETE FROM salons WHERE id = $1 RETURNING id`,
    [salonId]
  );
  return rows[0] ?? null;
}

// ── clearSalonData ───────────────────────────────────────────────────────────
//
// Unlike purgeSalon, this does NOT delete the salons row itself — it wipes
// every transactional/operational table scoped to the salon while keeping
// the account (salons row), its owner login (users), and its config
// (salon_settings, salon_subscriptions, billing_subscriptions) intact, so
// the salon stays active and doesn't need to re-onboard.
//
// Because the salons row survives, ON DELETE CASCADE from salons never
// fires — every table below must be deleted explicitly (there is no "the
// rest cascades for free" shortcut like purgeSalon has). List was built
// from a live information_schema introspection of every table carrying a
// salon_id/tenant_id column and the full FK graph beneath it, run against
// the dev DB on 2026-08-25. Re-verify the same way if a new salon-scoped
// table is added later — this list will not pick it up automatically.
//
// Ordering matters for a handful of RESTRICT/NO ACTION FKs that would
// otherwise abort the transaction:
//   - bundles.category_id -> service_categories is RESTRICT, so bundles
//     must go before service_categories.
//   - wa_review_prompts.review_id -> reviews is NO ACTION, so it must go
//     before reviews.
//   - purchases.supplier_id -> suppliers and
//     stock_movements.stocktake_id -> stocktakes are NO ACTION, so
//     purchases/purchase_items/stock_movements must go before
//     suppliers/stocktakes.
// Every other table here either has no incoming RESTRICT/NO ACTION FK from
// another table on this same list, or its children cascade from it
// (e.g. sale_items cascades from sales, client_addresses from clients).
const SALON_CLEAR_DATA_TABLES = [
  // Deepest first: rows only ever reached via a RESTRICT/NO ACTION FK from
  // another table on this list.
  "purchase_items", "purchases", "stock_movements", "wa_review_prompts",
  "bundle_services", "bundles",

  // Reviews — review_service_ratings.staff_id -> staff and
  // reviews.booking_id -> appointments are both plain (NO ACTION) FKs, so
  // both must be cleared before the Appointments/Staff sections below (they
  // used to sit near the bottom of this list, after both, which aborted the
  // delete with a foreign-key violation). wa_review_prompts (above) already
  // references reviews and is cleared first.
  "review_service_ratings", "reviews",

  // Payment Machine (POS terminal) integration — pos_payment_requests has
  // plain (NO ACTION) FKs to appointments/clients/sales/payments/
  // payment_terminals, so it must be cleared before any of those tables
  // below or the delete aborts with a foreign-key violation ("This can't be
  // deleted because other records still depend on it"). pos_payment_events
  // is NOT listed here — it has no salon_id/source_salon_id/dest_salon_id
  // column of its own (it's only reachable via pos_payment_request_id, a
  // NO ACTION FK), so the generic salon_id-column delete loop below would
  // silently skip it, leaving rows that then block deleting
  // pos_payment_requests. It's deleted explicitly by join, right before
  // this list is processed — see clearSalonData.
  "pos_payment_requests", "payment_terminals",
  "payment_provider_configs",

  // Clients & their sub-records (cascade from clients, listed for clarity —
  // harmless to delete explicitly even though clients cascade would too).
  "client_addresses", "client_emergency_contacts", "client_preferences",
  "client_notes", "clients",

  // Appointments / bookings
  "appointment_service_consumables", "appointments", "blocked_times",
  "booking_services", "bookings", "bookings_archive",

  // Sales / Quick Sale / invoices / payments
  // sales_import_batches must come after sales — sales.import_batch_id has a
  // plain (NO ACTION) FK to it, so a batch row still referenced by a sale
  // would abort the delete if cleared first.
  "sale_items", "sales", "sales_import_batches", "invoices", "invoices_archive", "payments",

  // Purchase Orders — order_items.product_id references products (NO
  // ACTION) and orders.supplier_id references suppliers (NO ACTION), so
  // both must be cleared before the catalog/inventory sections below.
  // order_receipts FIRST: order_receipt_items.order_item_id -> order_items is NO ACTION, so deleting order_items while a goods
  // receipt still lists them aborted every salon delete / Clear Data with "(order_receipt_items)". Deleting the receipts first
  // cascades their lines away (order_receipt_items -> order_receipts is ON DELETE CASCADE).
  "order_receipts", "order_items", "orders", "order_signatures",

  // Product audits & stock ledger — product_audit_items.product_id and
  // stock_ledger.product_id/.supplier_id are all plain (NO ACTION) FKs, and
  // supplier_payments.supplier_id, product_suppliers.product_id/
  // .supplier_id, and supplier_products.product_id/.supplier_id likewise,
  // so all six must be cleared before products (catalog section below) and
  // suppliers (Inventory section further down) or the delete aborts with a
  // foreign-key violation. product_audit_items also cascades from
  // product_audits.
  "product_audit_items", "product_audits", "stock_ledger", "supplier_payments",
  "product_suppliers", "supplier_products",

  // client_package_services.catalog_service_id -> services is a plain
  // (NO ACTION) FK, so it (and its CASCADE children) must be cleared before
  // the Services & products catalog below — used to sit in the Packages &
  // memberships section further down, after services, which aborted the
  // delete with a foreign-key violation.
  "client_package_service_schedules", "client_package_session_history",
  "client_package_services",

  // Services & products sold (catalog)
  "service_add_on_options", "service_add_on_groups", "service_consultation_forms",
  "service_consumables", "service_staff", "services", "service_categories",
  "product_photos", "product_unit_conversions", "products", "product_brands",
  "taxes",

  // Packages & memberships
  "client_packages", "package_offers",
  "package_services", "packages", "package_template_services",
  "package_templates", "membership_services", "membership_usage_log",
  "client_memberships", "memberships",

  // Staff-related transactional data
  "staff_addresses", "staff_emergency_contacts", "staff_commission_settings",
  "staff_wage_settings", "staff_pay_run_settings", "staff_leaves",
  "staff_schedules", "staff_services", "staff_biometric_mappings",
  "staff_branches", "staff_invitations",

  // Attendance
  "attendance", "attendance_settings",

  // Payroll & commissions
  "payroll_entries", "payroll_salary_advances",
  "commission_earned", "commission_settlements",
  "commission_rule_tiers", "commission_rules", "commission_slabs",
  "tip_earned", "tip_settlements",

  // Staff themselves — deleted only after every staff_id-referencing table
  // above, since most of those cascade FROM staff (deleting staff first
  // would be fine too, but this keeps the ordering self-evidently safe).
  // Does NOT touch users: staff.user_id -> users is CASCADE in the other
  // direction (deleting a staff row never deletes its linked login).
  "staff",

  // `subscriptions` (Razorpay-hosted flow) deliberately NOT cleared — despite
  // the name, it's the CURRENT active-plan table subscription.middleware.ts
  // checks first (billing_subscriptions is only its legacy/manual fallback).
  // A prior version of this list deleted it, which silently revoked the
  // salon's active subscription — locking the account out with
  // SUBSCRIPTION_REQUIRED until a new one was created. Preserved here the
  // same way salon_subscriptions/billing_subscriptions already are.

  // Cash management
  "cash_management_expenses", "cash_management",

  // Inventory / stock
  "branch_stock", "branch_stock_transfers", "stock_reconciliation",
  "stock_transfers", "consumable_usage", "stocktakes", "suppliers",

  // Enquiries
  "enquiries",

  // Marketing
  "campaign_recipients", "campaigns", "coupon_designs", "coupons",
  "wa_campaign_contacts", "wa_campaigns", "wa_messages", "wa_conversations",
  "wa_templates",
  // wa_scheduled_messages.automation_log_id -> wa_automation_logs is a plain
  // (NO ACTION) FK, so it must be cleared before wa_automation_logs.
  "wa_scheduled_messages", "wa_automation_logs", "wa_automation_templates",
  "wa_automation_sent_guard", "wa_salon_automation_settings",
  "whatsapp_configs", "whatsapp_credits",
  "loyalty_settings", "reward_points_ledger", "referral_ledger", "ewallet_ledger",

  // Marketplace listings tied to this salon (operational, not onboarding)
  "marketplace_bookings", "marketplace_booking_settings", "marketplace_features",
  "marketplace_images", "marketplace_locations", "marketplace_working_hours",
  "marketplace_listings", "marketplace_profiles",
  "booking_page_visits",

  // Branches (operational locations, not onboarding config)
  "branch_holidays", "branch_timings", "branch_owner_salons", "branches",

  // AI / notifications / devices / support / misc operational data
  "ai_agent_logs", "ai_chat_sessions", "ai_customer_memory", "ai_predictions",
  "ai_recommendations", "ai_token_usage",
  "business_health_scores",
  "device_tokens", "devices", "push_notification_receipts", "notifications",
  "support_tickets",
  "salon_brand_kits", "salon_invoice_counters", "salon_group_members",
  "bot_questions",
];

/**
 * Clears every transactional/operational table for a salon while keeping
 * the salon account, its owner's login, and its config/onboarding state
 * intact. Must be called with a PoolClient already inside an open
 * transaction — the caller owns commit/rollback.
 */
export async function clearSalonData(client: PoolClient, salonId: string): Promise<boolean> {
  const { rows: salons } = await client.query(`SELECT id FROM salons WHERE id = $1`, [salonId]);
  if (!salons[0]) return false;

  // attendance_breaks has no salon column and its FK to attendance is RESTRICT, so the generic attendance delete below would abort
  // on the first break; remove the breaks of this salon's attendance rows first.
  const { rows: hasBreaks } = await client.query(`SELECT to_regclass('public.attendance_breaks') AS t`);
  if (hasBreaks[0]?.t) {
    await client.query(
      `DELETE FROM attendance_breaks WHERE attendance_id IN (SELECT id FROM attendance WHERE salon_id = $1)`,
      [salonId]
    );
  }

  // asset_events is append-only: its trigger blocks UPDATE, and deleting an asset_incident would UPDATE events via ON DELETE SET NULL.
  // Plain DELETEs are allowed, so remove the salon's events first and the cascade then has nothing to update.
  const { rows: hasEvents } = await client.query(`SELECT to_regclass('public.asset_events') AS t`);
  if (hasEvents[0]?.t) await client.query(`DELETE FROM asset_events WHERE salon_id = $1`, [salonId]);

  // pos_payment_events has no salon-scope column of its own — it's only
  // reachable via pos_payment_request_id (NO ACTION FK) — so it can't go
  // through the generic salon_id-column loop below (SALON_CLEAR_DATA_TABLES
  // comment above explains why) and must be deleted by join before
  // pos_payment_requests is cleared.
  await client.query(
    `DELETE FROM pos_payment_events
     WHERE pos_payment_request_id IN (SELECT id FROM pos_payment_requests WHERE salon_id = $1)`,
    [salonId]
  );

  // One bulk lookup instead of two information_schema round-trips per table
  // (was ~280 sequential queries against a remote DB, slow enough to blow
  // past the frontend's request timeout).
  const { rows: colRows } = await client.query(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1)
       AND column_name IN ('salon_id', 'source_salon_id', 'dest_salon_id')`,
    [SALON_CLEAR_DATA_TABLES]
  );
  const colsByTable = new Map<string, string[]>();
  for (const { table_name, column_name } of colRows as { table_name: string; column_name: string }[]) {
    if (!colsByTable.has(table_name)) colsByTable.set(table_name, []);
    colsByTable.get(table_name)!.push(column_name);
  }

  // All the DELETEs go to Postgres in ONE round trip (simple-query protocol runs
  // a ;-separated script in order, inside the caller's transaction), not one
  // await per table: ~150 sequential round trips to a remote RDS made salon
  // delete/clear take 30s-2min and blow past the dev proxy / axios timeouts.
  // Statement order is exactly SALON_CLEAR_DATA_TABLES' (it encodes the FK
  // dependency order) and the first failing statement still aborts the
  // transaction with its FK error, same as before. Table/column names come from
  // that constant and information_schema; salonId is validated as a UUID before
  // being inlined (a multi-statement script can't take bind parameters).
  const stmts: string[] = [];
  for (const table of SALON_CLEAR_DATA_TABLES) {
    const colNames = colsByTable.get(table);
    if (!colNames || colNames.length === 0) continue;
    stmts.push(`DELETE FROM ${table} WHERE ${colNames.map((c: string) => `${c} = '${assertUuid(salonId)}'`).join(" OR ")}`);
  }
  if (stmts.length > 0) await client.query(stmts.join(";\n"));

  // The invoice/enquiry/purchase numbers above (sales.repository.ts,
  // enquiries.repository.ts, purchases.repository.ts) aren't derived from
  // the deleted rows — each is a running counter column on the salons row
  // itself (next_invoice_seq/next_enquiry_seq/next_purchase_seq), so wiping
  // the rows above left new records continuing from the old high number
  // instead of restarting at 1, same DEFAULT every salon starts at.
  await client.query(
    `UPDATE salons
     SET next_invoice_seq = 1, next_enquiry_seq = 1, next_purchase_seq = 1
     WHERE id = $1`,
    [salonId]
  );

  return true;
}

// Phone and address are independently business-owned fields again (Settings
// > Profile & Business > Contact Details / Business Address) — neither
// mirrors the owner's Personal Profile anymore. cash-management.service.ts's
// cash counter WhatsApp alerts fall back to the owner's personal users.phone
// on their own (resolveOwnerNotifyPhone) when salons.phone is empty, so
// existing salons that never set a business phone don't silently lose that
// alert.
const SALON_SELECT_WITH_OWNER_CONTACT = `
    SELECT s.id, s.owner_id, s.business_name, s.business_type, s.slug, s.description,
           s.logo_url, s.banner_url, s.email, s.phone, s.additional_phones, s.website_url, s.google_review_url,
           s.gst_number, s.pan_number, s.is_verified, s.is_active, s.onboarding_completed,
           s.address, s.address_line2, s.city, s.state, s.country, s.pincode, s.timezone,
           s.currency, s.business_category, s.gst_registration_type, s.created_at, s.updated_at,
           -- Read tolerantly: until Migration/add_salon_language.sql runs there is no column, and that must not break salons.
           COALESCE(to_jsonb(s) ->> 'language', 'en') AS language,
           -- Same tolerance for Migration/add_salon_coordinates.sql. NUMERIC
           -- would arrive as a string anyway, so the text form loses nothing.
           to_jsonb(s) ->> 'latitude'  AS latitude,
           to_jsonb(s) ->> 'longitude' AS longitude,
           to_jsonb(s) ->> 'place_id'  AS place_id
    FROM salons s
`;

// Columns the salon update may write. is_active, owner_id and the counters are deliberately absent.
const EDITABLE_SALON_COLUMNS = [
    "business_name", "business_type", "business_category", "slug", "description", "logo_url", "banner_url",
    "email", "phone", "additional_phones", "website_url", "google_review_url",
    "gst_number", "pan_number", "gst_registration_type",
    "address", "address_line2", "city", "state", "country", "pincode",
    "timezone", "currency", "language", "location_type", "team_type", "team_size", "onboarding_completed",
    "latitude", "longitude", "place_id",
    "bank_account_holder", "bank_account_number", "bank_account_type", "bank_branch", "bank_ifsc", "bank_name",
];

export const salonsRepository = {
    async findById(id: string): Promise<Salon | null> {
        const { rows } = await pool.query(`${SALON_SELECT_WITH_OWNER_CONTACT} WHERE s.id = $1`, [id]);
        return rows[0] || null;
    },

    // Same split as resolveOwnerNotifyPhone (cash-management.service.ts): the
    // owner's own login email (users.email) is where operational alerts like
    // "New Appointment"/"New Payment" go — Business Email (salons.email) is
    // customer-facing (receipts/booking page), and falls back to only if the
    // owner's personal email is somehow empty.
    async findOwnerEmailById(id: string): Promise<string | null> {
        const { rows } = await pool.query(
            `SELECT COALESCE(NULLIF(u.email, ''), s.email) AS email
             FROM salons s
             LEFT JOIN users u ON s.owner_id = u.id
             WHERE s.id = $1`,
            [id]
        );
        return rows[0]?.email || null;
    },

    async findBySlug(slug: string): Promise<Salon | null> {
        const { rows } = await pool.query(`SELECT * FROM salons WHERE slug = $1`, [slug]);
        return rows[0] || null;
    },

    async findByOwnerId(ownerId: string): Promise<Salon | null> {
        const { rows } = await pool.query(
            `${SALON_SELECT_WITH_OWNER_CONTACT} WHERE s.owner_id = $1 ORDER BY s.created_at DESC LIMIT 1`,
            [ownerId]
        );
        return rows[0] || null;
    },

    async listAll(): Promise<Salon[]> {
        const { rows } = await pool.query(`SELECT * FROM salons ORDER BY created_at DESC`);
        return rows;
    },

    // Just the id, for broadcast-style fan-out (e.g. spotlightService.publish
    // notifying every salon) — no point selecting every column of a
    // potentially large table when only salon_id is needed per iteration.
    async listAllActiveIds(): Promise<string[]> {
        const { rows } = await pool.query(`SELECT id FROM salons WHERE is_active = true`);
        return rows.map((r) => r.id);
    },

    async create(ownerId: string, data: CreateSalonBody): Promise<Salon> {
        const { rows } = await pool.query(
            `INSERT INTO salons (
        owner_id, business_name, business_type, slug, description,
        logo_url, banner_url, email, phone, website_url, gst_number, pan_number,
        address, address_line2, city, state, country, pincode,
        latitude, longitude, place_id
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
      RETURNING *`,
            [
                ownerId,
                data.business_name.trim(),
                data.business_type ?? null,
                data.slug ?? null,
                data.description ?? null,
                data.logo_url ?? null,
                data.banner_url ?? null,
                data.email ?? null,
                data.phone ?? null,
                data.website_url ?? null,
                data.gst_number ?? null,
                data.pan_number ?? null,
                data.address ?? null,
                data.address_line2 ?? null,
                data.city ?? null,
                data.state ?? null,
                data.country ?? null,
                data.pincode ?? null,
                data.latitude ?? null,
                data.longitude ?? null,
                data.place_id ?? null,
            ]
        );

        return rows[0];
    },

    async update(id: string, body: UpdateSalonBody): Promise<Salon> {
        const patch = safeColumns(body, { allow: EDITABLE_SALON_COLUMNS });
        const keys = Object.keys(patch) as (keyof UpdateSalonBody)[];

        // Nothing to update → return current
        if (keys.length === 0) {
            const { rows } = await pool.query(`SELECT * FROM salons WHERE id = $1`, [id]);
            return rows[0];
        }

        const setParts: string[] = [];
        const values: any[] = [];

        keys.forEach((k, idx) => {
            setParts.push(`${k} = $${idx + 1}`);
            values.push((patch as any)[k]);
        });

        // Always update updated_at
        setParts.push(`updated_at = NOW()`);

        values.push(id);

        const { rows } = await pool.query(
            `UPDATE salons
       SET ${setParts.join(", ")}
       WHERE id = $${values.length}
       RETURNING *`,
            values
        );

        // Messages, documents and bill rounding read the salon's currency through a short-lived cache — drop it so a
        // change takes effect immediately.
        if (patch.currency !== undefined) invalidateSalonCurrency(id);
        if (patch.language !== undefined) invalidateSalonLanguage(id);

        return rows[0];
    },

    // The plan the salon is on right now and when it is valid until (a free trial reports its trial end), for the onboarding-complete
    // email. A paid active plan wins over a trial; null when the salon has neither.
    async currentPlanSummary(salonId: string): Promise<{ plan_name: string | null; valid_until: string | null; is_trial: boolean } | null> {
        const { rows } = await pool.query(
            `SELECT sp.name AS plan_name, s.status, COALESCE(s.is_trial, FALSE) AS is_trial,
                    CASE WHEN s.status = 'trialing' THEN s.trial_ends_at ELSE s.current_period_end END AS valid_until
             FROM subscriptions s
             LEFT JOIN subscription_plans sp ON sp.id = s.plan_id
             WHERE s.salon_id = $1 AND s.status IN ('active', 'trialing')
             ORDER BY (s.status = 'active') DESC, s.current_period_end DESC NULLS LAST
             LIMIT 1`,
            [salonId]
        );
        const r = rows[0];
        return r ? { plan_name: r.plan_name ?? null, valid_until: r.valid_until ?? null, is_trial: Boolean(r.is_trial) || r.status === "trialing" } : null;
    },
};
