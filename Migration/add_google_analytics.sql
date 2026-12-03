-- Google Analytics 4 tracking.
--   marketplace_profiles.ga_*     each salon's own GA4, loaded only on its public booking page (Add-ons > Google Analytics).
--   platform_analytics_settings   SalonOx's own GA4 for the app (Super Admin > Super Meta > Configuration). ONE row.
-- Measurement IDs are public (visible in any page that uses them). No secret is stored here.
-- Safe to re-run. Run once per environment, before deploying the backend change.

ALTER TABLE marketplace_profiles
  ADD COLUMN IF NOT EXISTS ga_measurement_id VARCHAR(20),
  ADD COLUMN IF NOT EXISTS ga_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS ga_require_consent BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS platform_analytics_settings (
  id                BOOLEAN     PRIMARY KEY DEFAULT TRUE CHECK (id),
  ga_measurement_id VARCHAR(20),
  updated_by        UUID        REFERENCES users(id) ON DELETE SET NULL,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
