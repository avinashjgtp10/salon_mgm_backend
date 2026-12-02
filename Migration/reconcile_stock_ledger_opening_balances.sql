-- Makes each product's Stock Ledger add up to its current stock, for history that was never recorded.
-- IT DOES NOT CHANGE ANY STOCK. For every product whose entries don't add up to products.amount it writes ONE entry
-- for the difference, labelled "Ledger opening balance". Take a backup, deploy the new backend FIRST (so no old code
-- changes stock without an entry), and run while the salon isn't selling. Safe to run again: then nothing differs.
-- These entries count as stock in / out in reports for the day you run it.

-- 1. PREVIEW (run this alone first). After step 2 it must return no rows.
SELECT p.salon_id, p.id AS product_id, p.name, COALESCE(p.amount, 0) AS stock,
       COALESCE(SUM(l.quantity), 0) AS ledger_total, COALESCE(p.amount, 0) - COALESCE(SUM(l.quantity), 0) AS difference
  FROM products p LEFT JOIN stock_ledger l ON l.product_id = p.id AND l.salon_id = p.salon_id
 GROUP BY p.id
HAVING ABS(COALESCE(p.amount, 0) - COALESCE(SUM(l.quantity), 0)) >= 0.0005
 ORDER BY p.salon_id, p.name;

-- 2. FIX
BEGIN;
LOCK TABLE products IN SHARE ROW EXCLUSIVE MODE; -- no stock changes while the differences are worked out
INSERT INTO stock_ledger (salon_id, branch_id, product_id, transaction_type, reference, quantity, balance_after, reason)
SELECT p.salon_id, b.id, p.id,
       CASE WHEN d.difference > 0 THEN 'adjustment_in' ELSE 'adjustment_out' END,
       'Ledger opening balance', d.difference, COALESCE(p.amount, 0),
       'Ledger opening balance: earlier stock changes were not recorded'
  FROM products p
  CROSS JOIN LATERAL (SELECT COALESCE(p.amount, 0) - COALESCE(SUM(l.quantity), 0) AS difference
                        FROM stock_ledger l WHERE l.product_id = p.id AND l.salon_id = p.salon_id) d
  CROSS JOIN LATERAL (SELECT id FROM branches WHERE salon_id = p.salon_id ORDER BY is_main DESC, created_at DESC LIMIT 1) b
 WHERE ABS(d.difference) >= 0.0005;
COMMIT;
-- Products of a salon with no branch are skipped: they stay in the preview.
