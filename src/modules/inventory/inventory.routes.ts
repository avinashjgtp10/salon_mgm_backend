import { rateLimit } from "express-rate-limit";
import { recognizeAuditProduct, validateRecognition } from "./product-scanner.controller";
import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { requireModule } from "../../middleware/moduleLock.middleware";
import { roleMiddleware } from "../../middleware/role.middleware";
import { requirePermission, requireAnyPermission } from "../../middleware/permission.middleware";
import { uploadMiddleware } from "../../middleware/upload.middleware";
import {
    suppliersController,
    stockMovementsController,
    stocktakesController,
    stockTakeController,
    stockReconciliationController,
    consumableUsageController,
} from "./inventory.controller";
import { consumableInventoryController } from "./consumable-inventory.controller";
import { productInventoryController } from "./product-inventory.controller";
import { purchasesController } from "./purchases.controller";
import { supplierPaymentsController } from "./supplier-payments.controller";
import { ordersController } from "./orders.controller";
import { supplierProductsController } from "./supplier-products.controller";
import { productSuppliersController } from "./product-suppliers.controller";
import { productAuditController } from "./product-audit.controller";
import { stockLedgerController } from "./stock-ledger.controller";
import {
    validateCreateSupplier,
    validateUpdateSupplier,
    validateCreateStockMovement,
    validateStockTake,
} from "./inventory.validator";
import { validateCreatePurchase, validateCreateHistoricalPurchase, validateAddHistoricalItems, validateListPurchases } from "./purchases.validator";
import { validateCreateSupplierPayment } from "./supplier-payments.validator";
import { validateCreateOrder, validateReceiveOrder } from "./orders.validator";
import { validateResolveSupplierProduct } from "./supplier-products.validator";
import { validateAddProductSupplier, validateUpdateProductSupplier } from "./product-suppliers.validator";
import { supplierCatalogUpload } from "./supplier-products.upload";
import {
    validateCreateProductAudit,
    validateAddAuditItems,
    validateUpdateAuditItem,
    validateSubmitAudit,
    validateRejectAudit,
    validateApproveAudit,
} from "./product-audit.validator";
import {
    validateRequestId,
    validateCreateStockLedgerEntry,
    validateCreateStockTransfer,
    validateUpdateStockLedgerEntry,
} from "./stock-ledger.validator";

const router = Router();
const viewInventory = requirePermission("view_inventory");
const stockAdjustment = requirePermission("stock_adjustment");
const manageInventory = requirePermission("manage_inventory");
// Suppliers now have their own independent action permissions (see the
// Warehouse -> Suppliers permissions ticket) instead of one shared
// manage_suppliers key — View/Add/Edit/Delete/Payout can each be granted or
// withheld on their own.
const viewSuppliers = requirePermission("view_suppliers");
const createSuppliers = requirePermission("create_suppliers");
const editSuppliers = requirePermission("edit_suppliers");
const deleteSuppliers = requirePermission("delete_suppliers");
const supplierPayout = requirePermission("supplier_payout");
// Orders now have their own independent action permissions too (see the
// Warehouse -> Orders permissions ticket) instead of the shared
// view_inventory/manage_inventory pair. Delete Order previously had NO
// permission check at all (role-only, owner/admin) — closed the same way
// as every other zero-gating gap found this session.
// No separate view_order key — access to the Orders list (view_orders)
// implies access to a single order's details too, so the detail route is
// gated by the same permission rather than a redundant second one.
const viewOrders = requirePermission("view_orders");
const createOrder = requirePermission("create_order");
const editOrder = requirePermission("edit_order");
const cancelOrder = requirePermission("cancel_order");
const receiveOrder = requirePermission("receive_order");
// Signature upload is used from both the create and edit order flows.
const createOrEditOrder = requireAnyPermission(["create_order", "edit_order"]);

// Product Inventory (retail) now has its own independent View/Adjust
// Stock/Stock History permissions too (see the Warehouse -> Product
// Inventory ticket). Add/Edit/Delete Product are dedicated keys of their
// own too (products.routes.ts OR's them in as alternatives to Catalog's
// create_products/edit_products/delete_products on the shared /products
// routes).
const viewProductInventory = requirePermission("view_product_inventory");
const adjustProductStock = requirePermission("adjust_product_stock");
const viewProductStockHistory = requirePermission("view_product_stock_history");

// Consumable Inventory now has its own independent View/Adjust Stock/Usage
// permissions too (see the Warehouse -> Consumable Inventory ticket).
// Add/Edit Consumable are handled as OR-alternatives directly on Catalog's
// products.routes.ts (create_products/edit_products), since consumables ARE
// products (product_type consumable/both) — see that file for
// add_consumable/edit_consumable/activate_deactivate_consumable.
const viewConsumableInventory = requirePermission("view_consumable_inventory");
const adjustConsumableStock = requirePermission("adjust_consumable_stock");
const viewConsumableUsage = requirePermission("view_consumable_usage");
// A product with product_type "both" is BOTH a retail product and a
// consumable — ProductFormPage.tsx fetches/saves this consumable detail
// unconditionally whenever product_type is consumable/both, regardless of
// which page (Catalog Products, Warehouse Product Inventory, or Warehouse
// Consumable Inventory) the edit was opened from. Gating these two routes
// on view_consumable_inventory/adjust_consumable_stock alone broke editing
// a "both" product from Product Inventory for a staff member who only has
// the Product Inventory permissions — OR'ing in view/adjust_product_stock
// covers that case too.
const viewConsumableDetailOrProductInventory = requireAnyPermission(["view_consumable_inventory", "view_product_inventory"]);
const adjustConsumableStockOrProductStock = requireAnyPermission(["adjust_consumable_stock", "adjust_product_stock"]);
// Reports ticket: Supplier Report, Supplier Purchase History, and Consumable
// Usage Report have no dedicated backend endpoint — they reuse these
// existing feature routes. Per explicit instruction, the new report-specific
// key is OR'd alongside the existing feature permission (either one alone
// unlocks it) rather than building 3 new dedicated /api/report/* endpoints.
//
// Product List permission ticket: deliberately NOT OR'ing view_products in
// here — that would let Product List's background supplier-name fetch
// (ProductsListPage.tsx) succeed even with view_suppliers off, which is
// exactly the opposite of the requirement ("View Suppliers should be
// required, not optional, whenever View Products is on"). Instead
// view_products now depends_on view_suppliers in the catalog (see
// add_view_products_requires_view_suppliers.sql) — the Roles & Permissions
// editors cascade View Suppliers on automatically when View Products is
// turned on, and refuse to save a role/staff state with View Products on
// and View Suppliers off.
const viewSuppliersOrReport = requireAnyPermission(["view_suppliers", "view_report_supplier_report", "view_report_purchase_history"]);
const viewProductInventoryOrPurchaseHistoryReport = requireAnyPermission(["view_product_inventory", "view_report_purchase_history"]);
const viewInventoryOrConsumableUsageReport = requireAnyPermission(["view_inventory", "view_report_consumable_usage"]);

// Stock Ledger now has its own independent View/Edit/Delete/Stock Adjustment
// permissions too (see the Warehouse -> Stock Ledger ticket), replacing the
// shared view_inventory/manage_inventory/stock_adjustment triple for this
// section specifically (those three keys are still used by stock-movements/
// stock-takes/stock-reconciliation — legacy routes with no nav tab of their
// own anymore, out of scope here). Delete previously had NO staff access at
// all (owner/admin-only role gate) — widened to ownerAdminStaff so
// delete_stock_ledger is actually meaningful to grant.
const viewStockLedger = requirePermission("view_stock_ledger");
const editStockLedger = requirePermission("edit_stock_ledger");
const deleteStockLedger = requirePermission("delete_stock_ledger");
const stockLedgerAdjustment = requirePermission("stock_ledger_adjustment");

// Product Audit now has its own independent View/Create-Perform/Approve
// permissions too (see the Warehouse -> Product Audit ticket), replacing
// the shared view_inventory/manage_inventory pair for this workflow.
// Approve/Reject were previously owner/admin-only with no permission
// check at all — widened to ownerAdminStaff below so approve_product_audit
// is actually meaningful to grant a staff member.
const viewProductAudit = requirePermission("view_product_audit");
const createProductAudit = requirePermission("create_product_audit");
const approveProductAudit = requirePermission("approve_product_audit");

router.use(authMiddleware, requireModule("inventory"));

// ─── Suppliers ────────────────────────────────────────────────────────────────

router.post(
    "/suppliers",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createSuppliers,
    validateCreateSupplier,
    suppliersController.create
);

router.get(
    "/suppliers",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewSuppliersOrReport,
    suppliersController.list
);

router.post(
    "/suppliers/list",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewSuppliers,
    suppliersController.listPost
);

router.get(
    "/suppliers/filter-options",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewSuppliers,
    suppliersController.listFilterOptions
);

router.get(
    "/suppliers/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewSuppliers,
    suppliersController.getById
);

router.patch(
    "/suppliers/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    editSuppliers,
    validateUpdateSupplier,
    suppliersController.update
);

router.delete(
    "/suppliers/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    deleteSuppliers,
    suppliersController.delete
);

router.post(
    "/suppliers/:id/payments",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    supplierPayout,
    validateCreateSupplierPayment,
    supplierPaymentsController.create
);

router.patch(
    "/suppliers/:id/payments/:paymentId",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    supplierPayout,
    validateCreateSupplierPayment,
    supplierPaymentsController.update
);

router.delete(
    "/suppliers/:id/payments/:paymentId",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    supplierPayout,
    supplierPaymentsController.remove
);

router.get(
    "/suppliers/:id/payments",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewSuppliers,
    supplierPaymentsController.list
);

// ─── Supplier Products Catalog (Excel/CSV import + Suggested Products on
// New Order) — reuses the existing view_suppliers/edit_suppliers keys, no
// new permission key. See supplier-products.import.service.ts for the
// two-stage matching this powers.
router.get(
    "/suppliers/:id/products",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewSuppliers,
    supplierProductsController.list
);

router.post(
    "/suppliers/:id/products/import",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    editSuppliers,
    supplierCatalogUpload.single("file"),
    supplierProductsController.import
);

router.patch(
    "/suppliers/:id/products/:catalogId/resolve",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    editSuppliers,
    validateResolveSupplierProduct,
    supplierProductsController.resolve
);

// ─── Product Inventory (retail stock) ─────────────────────────────────────────
// Registered ahead of the generic /stock-movements routes so these more
// specific paths are matched first.

router.get(
    "/product-inventory",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductInventory,
    productInventoryController.list
);

router.get(
    "/product-inventory/filter-options",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductInventory,
    productInventoryController.filterOptions
);

router.get(
    "/product-inventory/history",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductStockHistory,
    productInventoryController.history
);

// Drawer aggregate: current stock, on-order, last purchase price, suppliers.
router.get(
    "/product-inventory/:id/detail",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductInventory,
    productInventoryController.detail
);

// ─── Product Suppliers (multi-supplier pricing per product) — additive
// alongside products.supplier_id/supply_price, which stay the "preferred/
// default supplier" for every existing reader. No new permission key.
router.get(
    "/product-inventory/:id/suppliers",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductInventory,
    productSuppliersController.list
);

router.post(
    "/product-inventory/:id/suppliers",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    adjustProductStock,
    validateAddProductSupplier,
    productSuppliersController.add
);

router.patch(
    "/product-inventory/:id/suppliers/:mappingId",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    adjustProductStock,
    validateUpdateProductSupplier,
    productSuppliersController.update
);

router.delete(
    "/product-inventory/:id/suppliers/:mappingId",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    adjustProductStock,
    productSuppliersController.remove
);

// ─── Purchases (supplier deliveries — multi-product, adds stock) ─────────────
// Registered ahead of /stock-movements for the same "more specific first"
// reason as the block above. A Purchase adds stock exactly like Add Stock
// does, so it sits behind the same stock_adjustment permission, not
// manage_inventory — a staff member who can Add Stock must also be able to
// record a Purchase.
// Staff to pick from in Record Purchase / Receive Against Order's "Received By"
// field — open to anyone who can do either of those two actions.
router.get(
    "/product-inventory/purchase-receivers",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    requireAnyPermission(["adjust_product_stock", "receive_order"]),
    purchasesController.listReceivers
);

router.post(
    "/product-inventory/purchases",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    adjustProductStock,
    validateCreatePurchase,
    purchasesController.create
);

// A past supplier bill recorded for the books only — never changes stock, so it needs the supplier-edit permission, not
// adjust_product_stock. Registered before /purchases/:id (POST, so no clash today, but keeps the specific routes together).
router.post(
    "/product-inventory/purchases/historical",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    editSuppliers,
    validateCreateHistoricalPurchase,
    purchasesController.createHistorical
);

router.put(
    "/product-inventory/purchases/historical/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    editSuppliers,
    validateCreateHistoricalPurchase,
    purchasesController.updateHistorical
);

// Add product lines to an existing past bill (append only; the bill's other fields and lines are untouched). Same permission as editing it.
router.post(
    "/product-inventory/purchases/historical/:id/items",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    editSuppliers,
    validateAddHistoricalItems,
    purchasesController.addHistoricalItems
);

router.delete(
    "/product-inventory/purchases/historical/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    deleteSuppliers,
    purchasesController.deleteHistorical
);

router.get(
    "/product-inventory/purchases",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductInventoryOrPurchaseHistoryReport,
    validateListPurchases,
    purchasesController.list
);

// Registered ahead of /purchases/:id — Express matches route registration
// order, and "chart" would otherwise be swallowed as an :id param.
router.get(
    "/product-inventory/purchases/chart",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductInventoryOrPurchaseHistoryReport,
    purchasesController.chart
);

router.get(
    "/product-inventory/purchases/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductInventoryOrPurchaseHistoryReport,
    purchasesController.getById
);

// ─── Orders (purchase orders — receiving against one links to Purchases) ───
// Registered ahead of /stock-movements for the same "more specific first"
// reason as Purchases above.

// Signature upload/gallery must be registered BEFORE /orders/:id or Express
// would match "upload-signature"/"signatures" as the :id param.
router.post(
    "/orders/upload-signature",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createOrEditOrder,
    uploadMiddleware.single("signature"),
    ordersController.uploadSignature
);

router.get(
    "/orders/signatures",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewOrders,
    ordersController.listSignatures
);

// Must stay above /orders/:id ("next-number" would otherwise be read as an id).
router.get(
    "/orders/next-number",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createOrder,
    ordersController.nextNumber
);

router.post(
    "/orders",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createOrder,
    validateCreateOrder,
    ordersController.create
);

router.get(
    "/orders",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewOrders,
    ordersController.list
);

router.get(
    "/orders/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewOrders,
    ordersController.getById
);

router.get(
    "/orders/:id/receipts",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewOrders,
    ordersController.listReceipts
);

router.post(
    "/orders/:id/receive",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    receiveOrder,
    validateReceiveOrder,
    ordersController.receive
);

// Verify Order tab — record-only (verified_qty/verified_damaged_qty), never
// moves stock or changes order.status. Same body shape/permission as
// receive() above, just a different write target.
router.post(
    "/orders/:id/verify",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    receiveOrder,
    validateReceiveOrder,
    ordersController.verify
);

// Cancel and Delete share one "Delete/Cancel Order" permission per the
// Warehouse -> Orders ticket (presented as a single action there, not two).
// Delete previously had NO permission check at all (role-only, owner/admin)
// — also widened to ownerAdminStaff so cancel_order is actually meaningful
// to grant a staff member for both actions, not just Cancel.
router.post(
    "/orders/:id/cancel",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    cancelOrder,
    ordersController.cancel
);

// Draft → Ordered. Gated by create_order — placing a draft is the same
// commitment as creating an order outright, just via the review step.
router.post(
    "/orders/:id/place",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createOrder,
    ordersController.place
);

// "Confirm Order" on the Verify Order tab — gated by receive_order, same
// permission as the actual Receive action this leads into.
router.post(
    "/orders/:id/start-verification",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    receiveOrder,
    ordersController.startVerification
);

// POST, not DELETE — see ordersController.delete for why.
router.post(
    "/orders/:id/delete",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    cancelOrder,
    ordersController.delete
);

// POST, not PUT/PATCH — see ordersController.update for why.
router.post(
    "/orders/:id/update",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    editOrder,
    validateCreateOrder,
    ordersController.update
);

// ─── Stock Movements ──────────────────────────────────────────────────────────

router.post(
    "/stock-movements",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    stockAdjustment,
    validateCreateStockMovement,
    stockMovementsController.create
);

router.get(
    "/stock-movements",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewInventory,
    stockMovementsController.list
);

router.get(
    "/stock-movements/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewInventory,
    stockMovementsController.getById
);

// ─── Stock Takes (Events) ─────────────────────────────────────────────────────

router.post(
    "/stock-takes",
    authMiddleware,
    roleMiddleware("salon_owner", "admin"),
    stocktakesController.create
);

router.get(
    "/stock-takes",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewInventory,
    stocktakesController.list
);

router.get(
    "/stock-takes/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewInventory,
    stocktakesController.getById
);

router.delete(
    "/stock-takes/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin"),
    stocktakesController.delete
);

// ─── Stock Take (Processing) ──────────────────────────────────────────────────

router.post(
    "/stock-take",
    authMiddleware,
    roleMiddleware("salon_owner", "admin"),
    validateStockTake,
    stockTakeController.process
);

// ─── Stock Reconciliation ─────────────────────────────────────────────────────
// Read-only now — its editable "Update All"/per-row save screen was replaced
// by Consumable Inventory's Adjust Stock action (see below). This GET is kept
// only because the Consumable Usage report still reads it for back-bar
// consumption totals; the old save endpoints had no remaining caller and were
// removed.

// GET  /inventory/stock-reconciliation?branch_id=&search=&category_id=
router.get(
    "/stock-reconciliation",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewInventoryOrConsumableUsageReport,
    stockReconciliationController.list
);

// ─── Consumable Inventory (dedicated page — replaces Stock Reconciliation's
// consumable-facing role) ───────────────────────────────────────────────────

// GET /inventory/consumables?search=&category_id=&brand_id=&supplier_id=&status=&unit=&service_id=&sort_by=&page=&limit=
router.get(
    "/consumables",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewConsumableInventory,
    consumableInventoryController.list
);

// GET /inventory/consumables/kpis
router.get(
    "/consumables/kpis",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewConsumableInventory,
    consumableInventoryController.kpis
);

// GET /inventory/consumables/dashboard?search=&category_id=&...&page=&limit=
// Combined list + KPIs in one call — same filters as GET /consumables above.
// Must be registered BEFORE /consumables/:id or Express would match
// "dashboard" as the :id param.
router.get(
    "/consumables/dashboard",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewConsumableInventory,
    consumableInventoryController.dashboard
);

// GET /inventory/consumables/usage-history?product_id=&service_id=&direction=&from=&to=&page=&limit=
// Must be registered BEFORE /consumables/:id or Express would match
// "usage-history" as the :id param.
router.get(
    "/consumables/usage-history",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewConsumableUsage,
    consumableInventoryController.usageHistory
);

// POST /inventory/consumables/usage-history/:id/revert
// Registered BEFORE /consumables/:id for the same reason as the GET above.
// Gated on adjust_consumable_stock, not view_consumable_usage: this MOVES
// stock, so seeing the history is not enough to undo it.
router.post(
    "/consumables/usage-history/:id/revert",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    adjustConsumableStock,
    consumableInventoryController.revertUsage
);

// GET /inventory/consumables/:id
router.get(
    "/consumables/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewConsumableDetailOrProductInventory,
    consumableInventoryController.getById
);

// POST /inventory/consumables/:id/adjust
router.post(
    "/consumables/:id/adjust",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    adjustConsumableStock,
    consumableInventoryController.adjustStock
);

// GET /inventory/consumables/:id/assigned-services — thin Service/Usage list
// for the table's "Assigned Services" click-popup (see Consumable Inventory redesign).
router.get(
    "/consumables/:id/assigned-services",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewConsumableInventory,
    consumableInventoryController.assignedServices
);

// GET/PUT /inventory/consumables/:id/unit-conversions — named-unit conversion
// factors (e.g. "Bottle" = 1000 ml) shown in the side panel and entered via
// the Add/Edit Consumable form.
router.get(
    "/consumables/:id/unit-conversions",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewConsumableInventory,
    consumableInventoryController.getUnitConversions
);
router.put(
    "/consumables/:id/unit-conversions",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    adjustConsumableStockOrProductStock,
    consumableInventoryController.replaceUnitConversions
);

// ─── Product Audit (mock-adjacent workflow — read-only against real stock;
// see product-audit.repository.ts) ────────────────────────────────────────────


// Smart Product Scanner: suggestion-only; audit and stock writes stay in the
// existing product/audit endpoints. Keys are derived from authenticated users.
router.post(
    "/product-audits/:id/recognize",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createProductAudit,
    rateLimit({ windowMs: 60000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
        keyGenerator: (req) => (req as typeof req & { user?: { userId?: string } }).user?.userId ?? "unauthenticated",
        message: { success: false, message: "Too many scans. Please wait a minute and retry." } }),
    validateRecognition,
    recognizeAuditProduct,
);

router.post(
    "/product-audits",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createProductAudit,
    validateCreateProductAudit,
    productAuditController.create
);

router.get(
    "/product-audits",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductAudit,
    productAuditController.list
);

router.get(
    "/product-audits/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewProductAudit,
    productAuditController.getById
);

// Deleting the whole audit record isn't one of the ticketed actions (only
// Create/Perform and Approve are) — left owner/admin-only, unchanged.
router.delete(
    "/product-audits/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin"),
    productAuditController.delete
);

router.post(
    "/product-audits/:id/items",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createProductAudit,
    validateAddAuditItems,
    productAuditController.addItems
);

router.delete(
    "/product-audits/:id/items/:itemId",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createProductAudit,
    productAuditController.removeItem
);

router.patch(
    "/product-audits/:id/items/:itemId",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createProductAudit,
    validateUpdateAuditItem,
    productAuditController.updateItem
);

router.post(
    "/product-audits/:id/submit",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createProductAudit,
    validateSubmitAudit,
    productAuditController.submitForReview
);

// Approve/reject are review actions — previously restricted to owner/admin
// with NO permission check at all (a staff member could never review
// regardless of any permission granted). Widened to ownerAdminStaff + a
// dedicated approve_product_audit permission so this is actually delegable
// per the Warehouse -> Product Audit ticket.
router.post(
    "/product-audits/:id/approve",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    approveProductAudit,
    validateApproveAudit,
    productAuditController.approve
);

router.post(
    "/product-audits/:id/reject",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    approveProductAudit,
    validateRejectAudit,
    productAuditController.reject
);

router.post(
    "/product-audits/:id/reopen",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    createProductAudit,
    productAuditController.reopen
);

// ─── Consumable Usage (from Calendar appointments) ────────────────────────────

// POST /inventory/consumable-usage
router.post(
    "/consumable-usage",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    manageInventory,
    consumableUsageController.save
);

// ─── Stock Ledger — full movement history per product, one row per
// transaction with the running balance already applied (see
// stock-ledger.repository.ts / Migration/create_stock_ledger_table.sql) ───────

router.post(
    "/stock-ledger",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    stockLedgerAdjustment,
    validateCreateStockLedgerEntry,
    validateRequestId,
    stockLedgerController.create
);

// Branch-to-branch transfer: one call writes both the transfer_out and transfer_in rows. It is a kind of stock
// adjustment, so it uses the same permission.
router.post(
    "/stock-ledger/transfer",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    stockLedgerAdjustment,
    validateCreateStockTransfer,
    stockLedgerController.createTransfer
);

router.get(
    "/stock-ledger",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewStockLedger,
    stockLedgerController.list
);

// POST /inventory/stock-ledger/list — same as GET /stock-ledger above, but
// filters travel in the JSON body (report-style) instead of the query string.
router.post(
    "/stock-ledger/list",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewStockLedger,
    stockLedgerController.search
);

router.get(
    "/stock-ledger/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewStockLedger,
    stockLedgerController.getById
);

router.get(
    "/stock-ledger/product/:productId/timeline",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    viewStockLedger,
    stockLedgerController.getTimelineForProduct
);

router.put(
    "/stock-ledger/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    editStockLedger,
    validateUpdateStockLedgerEntry,
    stockLedgerController.update
);

router.delete(
    "/stock-ledger/:id",
    authMiddleware,
    roleMiddleware("salon_owner", "admin", "staff"),
    deleteStockLedger,
    stockLedgerController.delete
);

export default router;
