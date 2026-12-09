-- Roles & Permissions: Product Inventory, Consumable Inventory, Product Audit and Stock Ledger move out of the
-- "Warehouse" module into their own "Stock" module, matching the "Stock" section of the Warehouse sidebar flyout.
-- Warehouse keeps Suppliers and Orders.
--
-- Only the display grouping changes: permission keys, their dependencies and every role's / staff member's grants
-- are untouched, so nobody gains or loses access. Safe to run again (rows already in "Stock" don't match).
-- Per project policy this file is NOT auto-run; apply it by hand against each environment (dev/QA/prod) in that order.

BEGIN;

UPDATE permissions
   SET module = 'Stock'
 WHERE module = 'Warehouse'
   AND group_name IN ('Product Inventory', 'Consumable Inventory', 'Product Audit', 'Stock Ledger');

COMMIT;
