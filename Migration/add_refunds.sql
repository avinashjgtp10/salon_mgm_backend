-- Client bill refunds (stage 1A): refund records + the "Refund Bill" permission.
-- The original bill (appointments / sales / payments) is never changed by a
-- refund; these two tables are the whole record of it.
--
-- refund_items keeps its own COPY of each refunded line: sale_items rows are
-- deleted and re-inserted whenever a sale is rewritten, so they can't be
-- referenced. line_key identifies the same line across those rewrites.
--
-- appointment_id / sale_id deliberately have no foreign key: a bill with a
-- refund is locked against delete in the app, and money history must not
-- disappear through a cascade. salon_id does cascade, so deleting a whole
-- salon still works.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev/QA/prod) in that order. Idempotent — safe to
-- re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS refunds (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id        UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  appointment_id  UUID NOT NULL,
  sale_id         UUID NOT NULL,
  client_id       UUID,
  amount          NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  tax_amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
  reason          TEXT NOT NULL,
  -- [{ "method": "Cash", "amount": 500 }, ...] — adds up to amount
  payment_methods JSONB NOT NULL,
  -- Sent by the client once per refund screen, so a repeated request can't
  -- record the same refund twice.
  request_id      UUID NOT NULL,
  created_by      UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT refunds_salon_request_key UNIQUE (salon_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_refunds_appointment ON refunds (appointment_id);
CREATE INDEX IF NOT EXISTS idx_refunds_sale ON refunds (sale_id);
CREATE INDEX IF NOT EXISTS idx_refunds_salon_created ON refunds (salon_id, created_at);

CREATE TABLE IF NOT EXISTS refund_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_id   UUID NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  line_key    TEXT NOT NULL,
  item_type   VARCHAR(20) NOT NULL CHECK (item_type IN ('service', 'product')),
  item_id     UUID,
  name        TEXT NOT NULL,
  staff_id    UUID,
  quantity    NUMERIC(10,2) NOT NULL CHECK (quantity > 0),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  tax_amount  NUMERIC(12,2) NOT NULL DEFAULT 0,
  -- Used from stage 1B (return product to stock).
  restocked   BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_refund_items_refund ON refund_items (refund_id);

-- Settings -> Roles & Permissions -> Calendar. No role or staff grants are
-- inserted on purpose: owners/admins always can, everyone else starts OFF.
INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on, display_order) VALUES
  ('refund_bill', 'Refund Bill',
   'Refund services and products on a bill',
   'Calendar', NULL, 'edit', 'high', ARRAY['view_appointment'], 8)
ON CONFLICT (key) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  depends_on = EXCLUDED.depends_on;

COMMIT;
