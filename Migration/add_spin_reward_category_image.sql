-- Spin the Wheel: a percentage / flat reward can be limited to service or product categories, and a reward can carry
-- a picture shown on the wheel.
--
--   category_ids  categories (service_categories) of the applies_to type; empty means not a category reward
--   image_url     picture stored by our own upload
--
-- Run after add_spin_reward_item_targets.sql and BEFORE deploying the backend. Idempotent.
-- Per project policy this file is created but NOT auto-run; apply it by hand against each environment (dev/QA/prod).

BEGIN;

ALTER TABLE spin_campaign_rewards
  ADD COLUMN IF NOT EXISTS category_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS image_url    TEXT;

ALTER TABLE spin_entries
  ADD COLUMN IF NOT EXISTS category_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

COMMIT;
