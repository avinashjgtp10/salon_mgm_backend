-- Supplier payments: what was still owed right after each payment, and a record of every edit and delete.
-- Run by hand BEFORE using payment edit / delete. Safe to run again.
-- Payments saved earlier keep balance_after NULL: their balance is worked out from the bills that existed then.

ALTER TABLE supplier_payments ADD COLUMN IF NOT EXISTS balance_after NUMERIC(12,2);

CREATE TABLE IF NOT EXISTS supplier_payment_history (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id    UUID        NOT NULL,
  supplier_id UUID        NOT NULL,
  payment_id  UUID        NOT NULL, -- no foreign key: the history outlives a deleted payment
  action      VARCHAR(10) NOT NULL CHECK (action IN ('edit', 'delete')),
  before      JSONB       NOT NULL,
  after       JSONB,
  changed_by  UUID,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_supplier_payment_history_supplier ON supplier_payment_history(salon_id, supplier_id);
