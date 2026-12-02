-- Product Audit: the stock as it was when each product was counted. Approval applies (counted - this) to the current
-- stock, so movements after the count are kept. Run by hand BEFORE using the new backend. Safe to run again.
-- Counts saved earlier stay NULL: their stock at counting time isn't known, so those must be entered again.
ALTER TABLE product_audit_items ADD COLUMN IF NOT EXISTS count_stock_base NUMERIC(14,3); -- in base units (ml/g/pcs)
ALTER TABLE product_audit_items ADD COLUMN IF NOT EXISTS counted_at TIMESTAMPTZ;
