-- Tabby provider-specific payment records + received webhook events.
--
-- Accounting is NOT duplicated here: the real payments / sales rows are written
-- only by pos-payments (finalizeSuccess -> payments.service.create), keyed by the
-- unique payments.pos_payment_request_id. tabby_payments holds what only Tabby
-- knows (session / payment ids, captured and refunded amounts, QR link) and links
-- back to the pos_payment_requests row.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev -> QA -> prod), BEFORE deploying the backend.
-- Requires create_pos_payments_tables.sql and create_payment_gateway_configs.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS tabby_payments (
  id                      UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id                UUID          NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  -- The bill = the appointment being paid.
  bill_id                 UUID          REFERENCES appointments(id),
  order_type              VARCHAR(30)   NOT NULL DEFAULT 'APPOINTMENT',
  channel                 VARCHAR(10)   NOT NULL DEFAULT 'POS',
  environment             VARCHAR(10)   NOT NULL DEFAULT 'TEST',
  -- Our reference sent as order.reference_id (PAY-XXXXX for POS).
  order_reference         VARCHAR(100)  NOT NULL,
  pos_payment_request_id  UUID          REFERENCES pos_payment_requests(id),
  tabby_session_id        VARCHAR(100),
  tabby_payment_id        VARCHAR(100),
  amount                  NUMERIC(12,2) NOT NULL,
  captured_amount         NUMERIC(12,2) NOT NULL DEFAULT 0,
  refunded_amount         NUMERIC(12,2) NOT NULL DEFAULT 0,
  currency                VARCHAR(10)   NOT NULL DEFAULT 'AED',
  -- Tabby's own lifecycle, upper-case: CREATED, AUTHORIZED, CLOSED, REJECTED, EXPIRED.
  status                  VARCHAR(20)   NOT NULL DEFAULT 'CREATED',
  checkout_url            TEXT,
  qr_code_url             TEXT,
  rejection_reason        VARCHAR(100),
  -- Capture claim: set by the single caller that wins the atomic UPDATE, so the
  -- redirect/poll, webhook and scheduler paths never capture twice.
  capture_claimed_at      TIMESTAMPTZ,
  capture_reference_id    VARCHAR(100),
  created_at              TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT tabby_payments_channel_check     CHECK (channel IN ('ONLINE', 'POS')),
  CONSTRAINT tabby_payments_environment_check CHECK (environment IN ('TEST', 'LIVE')),
  CONSTRAINT tabby_payments_status_check      CHECK (status IN ('CREATED', 'AUTHORIZED', 'CLOSED', 'REJECTED', 'EXPIRED')),
  CONSTRAINT tabby_payments_refund_cap_check  CHECK (refunded_amount <= captured_amount)
);

-- One row per Tabby payment id (NULL until the session response is saved).
CREATE UNIQUE INDEX IF NOT EXISTS uq_tabby_payments_tabby_payment_id
  ON tabby_payments (tabby_payment_id) WHERE tabby_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tabby_payments_pos_request
  ON tabby_payments (pos_payment_request_id) WHERE pos_payment_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tabby_payments_salon           ON tabby_payments (salon_id);
CREATE INDEX IF NOT EXISTS idx_tabby_payments_bill            ON tabby_payments (bill_id);
CREATE INDEX IF NOT EXISTS idx_tabby_payments_salon_status    ON tabby_payments (salon_id, status);
CREATE INDEX IF NOT EXISTS idx_tabby_payments_order_reference ON tabby_payments (salon_id, order_reference);

CREATE TABLE IF NOT EXISTS tabby_webhook_events (
  id                 UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Derived from OUR tabby_payments row, never from the incoming payload.
  salon_id           UUID         NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  tabby_payment_id   VARCHAR(100) NOT NULL,
  event_type         VARCHAR(30)  NOT NULL,
  payload            JSONB        NOT NULL,
  -- payment id + status + number of captures/refunds: a redelivery has the same key.
  dedupe_key         VARCHAR(255) NOT NULL,
  processing_status  VARCHAR(20)  NOT NULL DEFAULT 'RECEIVED',
  error_message      TEXT,
  received_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  processed_at       TIMESTAMPTZ,
  CONSTRAINT tabby_webhook_events_status_check CHECK (processing_status IN ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED')),
  CONSTRAINT tabby_webhook_events_dedupe_key UNIQUE (dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_tabby_webhook_events_salon   ON tabby_webhook_events (salon_id);
CREATE INDEX IF NOT EXISTS idx_tabby_webhook_events_payment ON tabby_webhook_events (tabby_payment_id);
CREATE INDEX IF NOT EXISTS idx_tabby_webhook_events_status  ON tabby_webhook_events (processing_status);

COMMIT;
