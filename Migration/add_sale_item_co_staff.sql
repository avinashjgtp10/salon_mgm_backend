-- Multiple staff on one service: sale_items.staff_id stays the main staff member,
-- co_staff_ids holds the others. Commission and refunds split the line equally
-- between all of them.
--
-- Per project policy this file is NOT auto-run; apply it by hand (dev, QA, prod).
-- Checkout works without it, but the main staff member then gets all the
-- commission, and bills made in that time never record the extra staff on their
-- lines. So run it BEFORE deploying the backend. Idempotent.

ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS co_staff_ids UUID[] NOT NULL DEFAULT '{}';
