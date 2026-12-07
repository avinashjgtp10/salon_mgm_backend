-- Spin the Wheel: a reward can be tied to particular services, products, packages or memberships.
--
--   applies_to  'bill' (the whole bill), 'service', 'product', 'package' or 'membership'
--   item_ids    the chosen items of that type; empty means any item of that type
--
-- Reward types become percent, flat, free_item and no_prize. Rewards and spins saved under the older
-- free_service / product_discount / "eligible services" shape are converted below. The old columns are left in place.
--
-- Run after create_spin_wheel.sql and BEFORE deploying the backend. Idempotent.
-- Per project policy this file is created but NOT auto-run; apply it by hand against each environment (dev/QA/prod).

BEGIN;

ALTER TABLE spin_campaign_rewards
  ADD COLUMN IF NOT EXISTS applies_to VARCHAR(12) NOT NULL DEFAULT 'bill',
  ADD COLUMN IF NOT EXISTS item_ids   JSONB       NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE spin_entries
  ADD COLUMN IF NOT EXISTS applies_to VARCHAR(12) NOT NULL DEFAULT 'bill',
  ADD COLUMN IF NOT EXISTS item_ids   JSONB       NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE spin_campaign_rewards DROP CONSTRAINT IF EXISTS spin_campaign_rewards_kind_check;
ALTER TABLE spin_campaign_rewards DROP CONSTRAINT IF EXISTS spin_campaign_rewards_applies_to_check;

-- Percentage / flat limited to some services.
UPDATE spin_campaign_rewards SET applies_to = 'service', item_ids = eligible_service_ids
 WHERE kind IN ('percent','flat') AND applies_to = 'bill' AND jsonb_array_length(eligible_service_ids) > 0;
UPDATE spin_entries SET applies_to = 'service', item_ids = eligible_service_ids
 WHERE kind IN ('percent','flat') AND applies_to = 'bill' AND jsonb_array_length(eligible_service_ids) > 0;

UPDATE spin_campaign_rewards
   SET kind = 'free_item', applies_to = 'service',
       item_ids = CASE WHEN service_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(service_id) END
 WHERE kind = 'free_service';
UPDATE spin_entries
   SET kind = 'free_item', applies_to = 'service',
       item_ids = CASE WHEN service_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(service_id) END
 WHERE kind = 'free_service';

UPDATE spin_campaign_rewards
   SET kind = COALESCE(value_type, 'percent'), applies_to = 'product',
       item_ids = CASE WHEN product_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(product_id) END
 WHERE kind = 'product_discount';
UPDATE spin_entries
   SET kind = COALESCE(value_type, 'percent'), applies_to = 'product',
       item_ids = CASE WHEN product_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(product_id) END
 WHERE kind = 'product_discount';

ALTER TABLE spin_campaign_rewards ADD CONSTRAINT spin_campaign_rewards_kind_check
  CHECK (kind IN ('percent','flat','free_item','no_prize'));
ALTER TABLE spin_campaign_rewards ADD CONSTRAINT spin_campaign_rewards_applies_to_check
  CHECK (applies_to IN ('bill','service','product','package','membership'));

COMMIT;
