-- One id per manual Stock Ledger adjustment, made by the screen. Sending the same one again (after a lost reply, say)
-- returns the saved entry instead of moving the stock a second time. Run by hand. Safe to run again.
-- Until it is run, adjustments still save; only the repeat protection is missing.

ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS request_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS stock_ledger_request_id_key ON stock_ledger (salon_id, request_id) WHERE request_id IS NOT NULL;
