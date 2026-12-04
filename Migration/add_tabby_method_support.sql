-- Lets 'tabby' be recorded as a payment method, and lets a refund carry the
-- gateway's own refund result.
--
-- 1. sales.payment_method: two earlier migrations set sales_payment_method_check
--    (add_pos_machine_payment_method.sql = a fixed list, create_salon_payment_methods.sql
--    = "non-empty"). Which one an environment ended up with depends on the order they
--    were run, and the fixed list would reject 'tabby' (the sales/invoice row would
--    silently fail to insert). Re-assert the permissive form; the application
--    (payment-method.util.ts + payment-methods module) vets names.
-- 2. refunds: gateway_* columns. Existing refunds (cash/card/UPI/wallet) leave them NULL.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev -> QA -> prod), BEFORE deploying the backend.

BEGIN;

ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_payment_method_check;
ALTER TABLE sales ADD CONSTRAINT sales_payment_method_check
  CHECK (payment_method IS NULL OR BTRIM(payment_method) <> '');

ALTER TABLE refunds ADD COLUMN IF NOT EXISTS gateway_provider   VARCHAR(30);
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS gateway_refund_id  VARCHAR(100);
-- PENDING (recorded, Tabby not confirmed yet), REFUNDED, FAILED.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS gateway_status     VARCHAR(20);
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS gateway_error      TEXT;
-- Stable idempotency key sent to the gateway for this refund.
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS gateway_reference  VARCHAR(100);

CREATE INDEX IF NOT EXISTS idx_refunds_gateway_pending
  ON refunds (gateway_provider, gateway_status) WHERE gateway_status IS NOT NULL;

COMMIT;
