-- Biometric devices: IP allow-list per device and installer claim codes.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand against each
-- environment (dev -> QA -> prod), BEFORE deploying the backend.
-- Idempotent: safe to run more than once.

BEGIN;

ALTER TABLE devices
  ADD COLUMN IF NOT EXISTS allowed_ips      TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS last_rejected_ip TEXT;

-- Keeps devices that are working today working: allow the address each was seen from in the last 7 days
-- (the last entry of the forwarded chain, which is the one our proxy added). REVIEW these afterwards.
UPDATE devices
   SET allowed_ips = ARRAY[regexp_replace(trim(regexp_replace(last_ip, '^.*,', '')), '^::ffff:', '')]
 WHERE cardinality(allowed_ips) = 0
   AND trim(COALESCE(last_ip, '')) <> ''
   AND last_seen > NOW() - INTERVAL '7 days';

-- One live claim per serial number, issued by an installer (super admin) for one salon.
CREATE TABLE IF NOT EXISTS device_claim_codes (
  serial_no       TEXT        PRIMARY KEY,
  salon_id        UUID        NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  code_hash       TEXT        NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  failed_attempts INTEGER     NOT NULL DEFAULT 0,
  created_by      UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
