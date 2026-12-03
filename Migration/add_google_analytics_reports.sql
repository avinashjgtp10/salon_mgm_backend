-- Google Analytics reports inside the app (run AFTER add_google_analytics.sql).
--   marketplace_profiles.ga_property_id   the salon's GA4 Property ID (digits), used to read its report.
--   platform_analytics_settings           SalonOx's own Property ID, and the Google service account used to read reports.
-- The service account key is stored encrypted (AES-256-GCM, modules/ai-credentials/secret-box.ts) and never returned.
-- Safe to re-run. Run once per environment, before deploying the backend change.

ALTER TABLE marketplace_profiles
  ADD COLUMN IF NOT EXISTS ga_property_id VARCHAR(20);

ALTER TABLE platform_analytics_settings
  ADD COLUMN IF NOT EXISTS ga_property_id VARCHAR(20),
  ADD COLUMN IF NOT EXISTS ga_service_email VARCHAR(255),
  ADD COLUMN IF NOT EXISTS ga_service_key_enc TEXT;
