-- Gift cards (Offers > Gift Cards).
--
--   gift_cards   one row per card sold. The money is taken on the sale day (counted like an e-wallet top-up); redeeming
--                moves the value into the recipient's e-wallet once.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev/QA/prod), BEFORE deploying the backend.

BEGIN;

CREATE TABLE IF NOT EXISTS gift_cards (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id            UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  code                VARCHAR(20) NOT NULL,
  amount              NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  buyer_client_id     UUID,
  buyer_name          VARCHAR(120),
  recipient_name      VARCHAR(120) NOT NULL,
  recipient_dial_code VARCHAR(8) NOT NULL,
  recipient_phone     VARCHAR(20) NOT NULL,
  payment_method      VARCHAR(40) NOT NULL,
  expires_at          DATE,
  status              VARCHAR(10) NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active','redeemed','cancelled')),
  sold_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  redeemed_at         TIMESTAMPTZ,
  redeemed_client_id  UUID,
  cancelled_at        TIMESTAMPTZ,
  created_by          UUID
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_gift_cards_salon_code ON gift_cards (salon_id, code);
CREATE INDEX IF NOT EXISTS idx_gift_cards_salon_sold ON gift_cards (salon_id, sold_at DESC);

COMMIT;
