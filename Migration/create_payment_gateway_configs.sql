-- Settings > Payment Gateways > Tabby: one row per salon + provider + environment.
--
-- Unlike payment_provider_configs (plaintext jsonb, used by the Payment Machine
-- module), the secret key and the webhook signing secret are stored ENCRYPTED
-- (AES-256-GCM via ai-credentials/secret-box.ts). Only the last 4 characters of
-- the secret key are kept in clear so the UI can show "saved ····abcd".
--
-- TEST and LIVE credentials live in separate rows (unique per environment) so
-- a test key can never be used for a live payment, or the other way round.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev -> QA -> prod), BEFORE deploying the backend.

BEGIN;

CREATE TABLE IF NOT EXISTS payment_gateway_configs (
  id                       UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id                 UUID          NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  provider                 VARCHAR(30)   NOT NULL,
  environment              VARCHAR(10)   NOT NULL DEFAULT 'TEST',
  -- Tabby region: decides the API base URL (api.tabby.ai vs api.tabby.sa).
  region                   VARCHAR(10)   NOT NULL DEFAULT 'UAE',
  encrypted_secret_key     TEXT,
  secret_last4             VARCHAR(4),
  -- Public key (pk_...) is safe for the browser; used by Tabby on-site snippets.
  public_key               VARCHAR(255),
  -- Tabby merchant / branch code (MID).
  merchant_code            VARCHAR(100),
  currency                 VARCHAR(10)   NOT NULL DEFAULT 'AED',
  -- POS: location sent with every in-store session.
  latitude                 NUMERIC(9,6),
  longitude                NUMERIC(9,6),
  -- The webhook Tabby calls for this key pair, and the secret that signs it.
  webhook_id               VARCHAR(100),
  encrypted_webhook_secret TEXT,
  online_enabled           BOOLEAN       NOT NULL DEFAULT FALSE,
  pos_enabled              BOOLEAN       NOT NULL DEFAULT FALSE,
  is_active                BOOLEAN       NOT NULL DEFAULT FALSE,
  last_tested_at           TIMESTAMPTZ,
  last_test_result         VARCHAR(255),
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_gateway_configs_environment_check CHECK (environment IN ('TEST', 'LIVE')),
  CONSTRAINT payment_gateway_configs_salon_provider_env_key UNIQUE (salon_id, provider, environment)
);

CREATE INDEX IF NOT EXISTS idx_payment_gateway_configs_salon_provider
  ON payment_gateway_configs (salon_id, provider);

-- Settings > Payment Gateways permissions. Owners/admins always pass; staff get
-- these only when a role is granted them explicitly (no automatic backfill).
INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on) VALUES
  ('view_settings_payment_gateways', 'Payment Gateways', 'Open the Payment Gateways settings section', 'Settings', 'Tools', 'view',   'low',  NULL),
  ('manage_payment_gateways',        'Payment Gateways', 'Add, edit, test and enable payment gateway credentials (Tabby)', 'Settings', 'Tools', 'manage', 'high', ARRAY['view_settings_payment_gateways'])
ON CONFLICT (key) DO NOTHING;

COMMIT;
