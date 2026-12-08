-- Gift cards: the bill each card is sold on, so cancelling the card cancels its bill.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand against each environment (dev/QA/prod),
-- after create_gift_cards.sql and BEFORE deploying the backend.
--
-- Cards sold before this have no bill and stay as they were.

BEGIN;

ALTER TABLE gift_cards ADD COLUMN IF NOT EXISTS sale_id UUID;
CREATE INDEX IF NOT EXISTS idx_gift_cards_sale ON gift_cards (sale_id) WHERE sale_id IS NOT NULL;

COMMIT;
