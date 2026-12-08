-- Removes Warehouse permission keys that nothing reachable checks any more:
--   view_order                         duplicate of view_orders; no route or screen ever checked it
--   add_product                        never enforced; the Product Inventory page it belonged to was removed
--   download_product_inventory_pdf / _excel / _csv
--                                      only the removed Product Inventory page checked them
--   delete_stock_ledger                the DELETE /stock-ledger/:id route is gone: ledger entries are permanent
--                                      (a mistake is corrected with a Stock Adjustment)
--
-- Keys that other routes still use are NOT touched here (edit_stock_ledger, view_inventory, manage_inventory,
-- stock_adjustment, view_product_inventory, adjust_product_stock, view_product_stock_history, edit_product,
-- delete_product).
--
-- Per project policy this file is created but NOT auto-run; apply it by hand against each environment (dev/QA/prod)
-- in that order. Run it AFTER the backend that drops the DELETE route is deployed. Safe to run again.

BEGIN;

-- Audit history rows referencing these keys are kept (before/after JSONB already captures what changed);
-- only the now-invalid FK is cleared.
UPDATE permission_audit_log
SET permission_key = NULL
WHERE permission_key IN ('view_order', 'add_product', 'download_product_inventory_pdf', 'download_product_inventory_excel',
                         'download_product_inventory_csv', 'delete_stock_ledger');

DELETE FROM role_permissions
WHERE permission_key IN ('view_order', 'add_product', 'download_product_inventory_pdf', 'download_product_inventory_excel',
                         'download_product_inventory_csv', 'delete_stock_ledger');

DELETE FROM staff_permission_overrides
WHERE permission_key IN ('view_order', 'add_product', 'download_product_inventory_pdf', 'download_product_inventory_excel',
                         'download_product_inventory_csv', 'delete_stock_ledger');

-- Anything that listed a removed key as its prerequisite.
UPDATE permissions
SET depends_on = array_remove(array_remove(array_remove(array_remove(array_remove(array_remove(depends_on,
    'view_order'), 'add_product'), 'download_product_inventory_pdf'), 'download_product_inventory_excel'),
    'download_product_inventory_csv'), 'delete_stock_ledger')
WHERE depends_on && ARRAY['view_order', 'add_product', 'download_product_inventory_pdf', 'download_product_inventory_excel',
                          'download_product_inventory_csv', 'delete_stock_ledger'];

DELETE FROM permissions
WHERE key IN ('view_order', 'add_product', 'download_product_inventory_pdf', 'download_product_inventory_excel',
              'download_product_inventory_csv', 'delete_stock_ledger');

COMMIT;
