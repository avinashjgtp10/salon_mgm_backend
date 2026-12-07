-- Percentage per staff member on a shared service line, as { "<staff id>": percent }.
-- NULL means the line is split equally. Commission and refunds follow these percentages.
--
-- Per project policy this file is NOT auto-run; apply it by hand (dev, QA, prod),
-- after add_sale_item_co_staff.sql and BEFORE deploying the backend. Checkout works
-- without it, but every shared line is then split equally. Idempotent.

ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS staff_shares JSONB;
