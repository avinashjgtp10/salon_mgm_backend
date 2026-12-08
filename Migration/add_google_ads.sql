-- Google Ads conversion tracking, per salon (Add-ons > Google Ads).
-- Loaded only on that salon's public booking page, and only after the visitor accepts cookies.
-- The tag ID and conversion label are public (visible in any page that uses them). No secret is stored here.
-- Empty and off by default: no salon is tracked until it saves its own values.
-- Safe to re-run. Run once per environment, before deploying the backend change.

ALTER TABLE marketplace_profiles
  ADD COLUMN IF NOT EXISTS google_ads_tag_id VARCHAR(20),
  ADD COLUMN IF NOT EXISTS google_ads_conversion_label VARCHAR(64),
  ADD COLUMN IF NOT EXISTS google_ads_enabled BOOLEAN NOT NULL DEFAULT FALSE;
