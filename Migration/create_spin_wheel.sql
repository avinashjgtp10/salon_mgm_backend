-- Spin the Wheel marketing campaigns (Marketing > Spin the Wheel).
--
--   spin_campaigns        one promotional wheel per salon
--   spin_campaign_rewards the slices of a wheel (prize, chance, stock, rules)
--   spin_entries          one row per spin: the participant and what they won.
--                         The prize is copied onto the row, so editing the wheel
--                         later never changes a reward a customer already holds.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev/QA/prod), BEFORE deploying the backend.

BEGIN;

CREATE TABLE IF NOT EXISTS spin_campaigns (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id               UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  name                   VARCHAR(120) NOT NULL,
  slug                   VARCHAR(160) NOT NULL UNIQUE,
  description            TEXT,
  heading                VARCHAR(160),
  banner_url             TEXT,
  terms                  TEXT,
  status                 VARCHAR(12) NOT NULL DEFAULT 'draft'
                           CHECK (status IN ('draft','active','paused','completed')),
  start_date             DATE NOT NULL,
  end_date               DATE NOT NULL,
  allow_existing_clients BOOLEAN NOT NULL DEFAULT TRUE,
  usable_from            VARCHAR(12) NOT NULL DEFAULT 'same_day'
                           CHECK (usable_from IN ('same_day','next_visit')),
  expiry_type            VARCHAR(8) NOT NULL DEFAULT 'days' CHECK (expiry_type IN ('fixed','days')),
  expiry_date            DATE,
  expiry_days            INTEGER,
  created_by             UUID,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at             TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_spin_campaigns_salon ON spin_campaigns (salon_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS spin_campaign_rewards (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id          UUID NOT NULL REFERENCES spin_campaigns(id) ON DELETE CASCADE,
  label                VARCHAR(60) NOT NULL,
  kind                 VARCHAR(20) NOT NULL
                         CHECK (kind IN ('percent','flat','free_service','product_discount','no_prize')),
  value                NUMERIC(10,2) NOT NULL DEFAULT 0,
  value_type           VARCHAR(8) CHECK (value_type IN ('percent','flat')),
  service_id           UUID,
  product_id           UUID,
  item_name            VARCHAR(200),
  probability          NUMERIC(6,3) NOT NULL DEFAULT 0,
  stock                INTEGER,
  won_count            INTEGER NOT NULL DEFAULT 0,
  min_bill             NUMERIC(10,2) NOT NULL DEFAULT 0,
  max_discount         NUMERIC(10,2),
  eligible_service_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  color                VARCHAR(9) NOT NULL DEFAULT '#111827',
  sort_order           INTEGER NOT NULL DEFAULT 0,
  is_active            BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE INDEX IF NOT EXISTS idx_spin_rewards_campaign ON spin_campaign_rewards (campaign_id);

CREATE TABLE IF NOT EXISTS spin_entries (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id             UUID NOT NULL REFERENCES spin_campaigns(id) ON DELETE CASCADE,
  salon_id                UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  reward_id               UUID REFERENCES spin_campaign_rewards(id) ON DELETE SET NULL,
  client_id               UUID REFERENCES clients(id) ON DELETE SET NULL,
  is_new_client           BOOLEAN NOT NULL DEFAULT FALSE,
  name                    VARCHAR(160) NOT NULL,
  phone_country_code      VARCHAR(8),
  phone_number            VARCHAR(20) NOT NULL,
  phone_key               VARCHAR(20) NOT NULL,
  email                   VARCHAR(200),
  kind                    VARCHAR(20) NOT NULL,
  label                   VARCHAR(60) NOT NULL,
  value                   NUMERIC(10,2) NOT NULL DEFAULT 0,
  value_type              VARCHAR(8),
  service_id              UUID,
  product_id              UUID,
  item_name               VARCHAR(200),
  min_bill                NUMERIC(10,2) NOT NULL DEFAULT 0,
  max_discount            NUMERIC(10,2),
  eligible_service_ids    JSONB NOT NULL DEFAULT '[]'::jsonb,
  code                    VARCHAR(20),
  valid_from              DATE,
  expires_at              DATE,
  status                  VARCHAR(10) NOT NULL CHECK (status IN ('no_prize','available','redeemed')),
  redeemed_at             TIMESTAMPTZ,
  redeemed_appointment_id UUID,
  redeemed_amount         NUMERIC(10,2),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One spin per mobile number per campaign.
CREATE UNIQUE INDEX IF NOT EXISTS ux_spin_entries_campaign_phone ON spin_entries (campaign_id, phone_key);
CREATE UNIQUE INDEX IF NOT EXISTS ux_spin_entries_salon_code ON spin_entries (salon_id, code) WHERE code IS NOT NULL;
-- One spin reward per bill.
CREATE UNIQUE INDEX IF NOT EXISTS ux_spin_entries_bill ON spin_entries (redeemed_appointment_id) WHERE redeemed_appointment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_spin_entries_client ON spin_entries (salon_id, client_id);

COMMIT;
