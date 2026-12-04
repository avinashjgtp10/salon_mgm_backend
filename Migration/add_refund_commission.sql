-- Client bill refunds (stage 5): staff commission taken back by a refund is saved
-- as its own negative commission_earned row. refund_id marks those rows, so they
-- can be recalculated without touching what was originally earned.
--
-- Run after add_refunds.sql. Per project policy this file is NOT auto-run; apply
-- it by hand (dev, QA, prod) BEFORE deploying the stage 5 backend: refunds are
-- refused until the column exists. Idempotent.

ALTER TABLE commission_earned ADD COLUMN IF NOT EXISTS refund_id UUID;

CREATE INDEX IF NOT EXISTS idx_commission_earned_refund ON commission_earned (sale_id) WHERE refund_id IS NOT NULL;
