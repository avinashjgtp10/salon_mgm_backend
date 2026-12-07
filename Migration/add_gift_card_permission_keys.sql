-- Gift card permissions: Offers > Gift Cards.
--
--   view_gift_cards    see the cards sold and their status
--   manage_gift_cards  sell, send again and cancel
--
-- Redeeming a code at checkout needs no new key: whoever can bill can redeem.
-- Owners and admins bypass every permission check; staff get access only by being granted these keys from Roles.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev/QA/prod), after create_gift_cards.sql.

BEGIN;

INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on) VALUES
  ('view_gift_cards',   'View Gift Cards',   'Access the gift cards sold and their status', 'Settings', 'Gift Cards', 'view',   'low',    ARRAY[]::text[]),
  ('manage_gift_cards', 'Manage Gift Cards', 'Sell, send again or cancel a gift card',      'Settings', 'Gift Cards', 'manage', 'high',   ARRAY['view_gift_cards'])
ON CONFLICT (key) DO NOTHING;

COMMIT;
