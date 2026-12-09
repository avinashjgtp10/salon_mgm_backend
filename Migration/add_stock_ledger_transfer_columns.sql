-- Branch-to-branch stock transfers (POST /inventory/stock-ledger/transfer).
-- Run by hand against each environment. Safe to run again.
--
-- transfer_group_id is shared by a transfer's transfer_out and transfer_in rows; the source and destination branch are
-- written on both. All three are NULL for every other transaction type.

ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS transfer_group_id UUID;
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS source_branch_id UUID;
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS destination_branch_id UUID;

CREATE INDEX IF NOT EXISTS idx_stock_ledger_transfer_group ON stock_ledger(transfer_group_id);

-- A second guard against applying a transfer twice (the server already refuses repeats): one row per side.
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_ledger_transfer_side
    ON stock_ledger(transfer_group_id, transaction_type)
    WHERE transfer_group_id IS NOT NULL;
