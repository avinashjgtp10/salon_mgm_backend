-- Gift cards: count a card only once in Total Sale. The card's bill counts it on the sale day, so the part of a later
-- bill paid with that money is taken off.
--
--   ewallet_ledger.gift_amount   how much of this wallet movement is gift card money (+ in, - spent)
--   payments.gift_card_used      how much of this payment's eWallet amount was gift card money
--
-- Per project policy this file is created but NOT auto-run; apply it by hand against each environment (dev/QA/prod),
-- after add_gift_card_sale.sql and BEFORE deploying the backend.

BEGIN;

ALTER TABLE ewallet_ledger ADD COLUMN IF NOT EXISTS gift_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gift_card_used NUMERIC(12,2) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_payments_gift_card_used ON payments (appointment_id) WHERE gift_card_used > 0;

-- Cards with a bill that were already redeemed, where the client has spent nothing from the wallet since. (Money already
-- spent before this file was run can't be traced and stays counted as before.)
UPDATE ewallet_ledger l
   SET gift_amount = l.amount
  FROM gift_cards g
 WHERE l.source_type = 'gift_card' AND l.source_id::text = g.id::text AND g.sale_id IS NOT NULL AND l.gift_amount = 0
   AND NOT EXISTS (SELECT 1 FROM ewallet_ledger x
                    WHERE x.client_id = l.client_id AND x.amount < 0 AND x.created_at >= l.created_at);

COMMIT;
