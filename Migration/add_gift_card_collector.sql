-- Gift cards: the client the card is for, and the staff member who collected the money.
-- Cards sold earlier stay NULL. Run after create_gift_cards.sql and add_gift_card_sale.sql,
-- by hand on each environment, BEFORE deploying the backend.

BEGIN;

ALTER TABLE gift_cards
  ADD COLUMN IF NOT EXISTS recipient_client_id UUID,
  ADD COLUMN IF NOT EXISTS collected_by_staff_id UUID REFERENCES staff(id) ON DELETE SET NULL;

COMMIT;
