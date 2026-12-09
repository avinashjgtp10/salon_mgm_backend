-- Which bills (purchases) a supplier payment was made for.
--
-- A payment normally goes against the supplier's whole balance and clears the oldest bills first. When the payer ticks specific purchase
-- orders in "Create Payout", the payment is recorded against exactly those bills: one row here per bill, summing to at most the payment.
-- Any part of a payment that has no row here (older payments, or payments with no bill ticked) keeps the oldest-first behaviour.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand against each environment. Until it is applied, payments with
-- no bill ticked work exactly as before and a payment that names bills is refused with a clear message.

CREATE TABLE IF NOT EXISTS supplier_payment_allocations (
  id          UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id    UUID          NOT NULL,
  payment_id  UUID          NOT NULL REFERENCES supplier_payments(id) ON DELETE CASCADE,
  purchase_id UUID          NOT NULL REFERENCES purchases(id)         ON DELETE CASCADE,
  amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_spa_payment  ON supplier_payment_allocations(payment_id);
CREATE INDEX IF NOT EXISTS idx_spa_purchase ON supplier_payment_allocations(purchase_id);
CREATE INDEX IF NOT EXISTS idx_spa_salon    ON supplier_payment_allocations(salon_id);
