-- Product Audit: the stock as it was when each product was counted. Approval applies (counted - this) to the current
-- stock, so movements after the count are kept. Run by hand BEFORE using the new backend. Safe to run again.
ALTER TABLE product_audit_items ADD COLUMN IF NOT EXISTS count_stock_base NUMERIC(14,3); -- in base units (ml/g/pcs)
ALTER TABLE product_audit_items ADD COLUMN IF NOT EXISTS counted_at TIMESTAMPTZ;

-- Backfill: counts saved before this migration have no snapshot, and approval refuses them (COUNT_SNAPSHOT_MISSING)
-- until they are counted again. For audits that are not finished yet, use the stock the audit recorded for the
-- item (system_qty, in packs) as the stock at counting time, and the last time the line was saved as the count time.
-- Approval then behaves as it did before snapshots existed: it applies (counted - system_qty). Movements made
-- between the audit being started and approved are not accounted for on these old lines, which is the limitation
-- the snapshot removes for new counts. Completed and rejected audits are left alone. Only rows that are still
-- empty are filled, so running this again changes nothing.
UPDATE product_audit_items pai
   SET count_stock_base = pai.system_qty * COALESCE(NULLIF(p.bottle_size::numeric, 0), 1),
       counted_at       = pai.updated_at
  FROM product_audits pa, products p
 WHERE pa.id = pai.audit_id
   AND p.id = pai.product_id
   AND pa.status IN ('in_progress', 'pending_review')
   AND pai.physical_qty IS NOT NULL
   AND pai.count_stock_base IS NULL;
