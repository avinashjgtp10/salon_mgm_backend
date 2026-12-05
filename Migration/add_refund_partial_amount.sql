-- Part-amount refunds: staff can type less than an item's price. The refunded
-- quantity is saved as the matching share of the item (200 of a 500 service =
-- 0.4), which needs more than the original two decimals.
--
-- Needs add_refunds.sql first. Existing rows keep their values.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev/QA/prod) in that order. Safe to re-run.

BEGIN;

ALTER TABLE refund_items ALTER COLUMN quantity TYPE NUMERIC(14,6);

COMMIT;
