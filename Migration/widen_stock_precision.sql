-- INV-001: part quantities of consumables must be kept, not rounded.
-- products.amount and stock_movements.quantity kept 2 decimals, while usage, bottle sizes and the Stock Ledger keep 3, so a
-- third decimal was rounded away in the stock itself. Widening only: no stored value changes. Safe to re-run.
-- Apply by hand to each environment (dev/QA/prod). It briefly locks the two tables, so run it at a quiet time.
BEGIN;

ALTER TABLE products        ALTER COLUMN amount   TYPE NUMERIC(14,3);
ALTER TABLE stock_movements ALTER COLUMN quantity TYPE NUMERIC(14,3);

COMMIT;
