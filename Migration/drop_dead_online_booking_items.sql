-- Drops online booking database items that no code uses any more.
--
-- ⚠️  ORDER MATTERS, on every environment:
--   1. backfill_online_booking_opt_in.sql must already have been run (it reads marketplace_saved_links).
--   2. Deploy the backend that no longer writes these columns. The previous backend would fail to save the
--      Online Booking Page once the columns are gone.
--   3. Then run this file.
--
-- Deliberately NOT dropped, because the unmerged branch SCRUM-4791-marketplace uses them:
--   marketplace_onboarding, marketplace_service_settings, marketplace_profiles.business_email,
--   marketplace_profiles.cover_url, marketplace_locations.
--
-- Anything holding data is copied into a _removed_* table first. Idempotent: safe to run more than once.

BEGIN;

-- ── Copies ───────────────────────────────────────────────────────────────────

DO $$
BEGIN
  IF to_regclass('public.marketplace_saved_links') IS NOT NULL THEN
    CREATE TABLE IF NOT EXISTS _removed_marketplace_saved_links AS TABLE marketplace_saved_links;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'marketplace_profiles' AND column_name = 'tagline')
     AND EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'marketplace_profiles' AND column_name = 'business_phone_country_code') THEN
    CREATE TABLE IF NOT EXISTS _removed_marketplace_profile_columns AS
      SELECT id, salon_id, tagline, business_phone_country_code FROM marketplace_profiles;
  END IF;

  -- The "show in online booking" switch: online booking stopped reading it, so keep who had it off.
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'staff' AND column_name = 'show_in_online_booking') THEN
    CREATE TABLE IF NOT EXISTS _removed_staff_show_in_online_booking AS
      SELECT id AS staff_id, salon_id, show_in_online_booking FROM staff WHERE show_in_online_booking = FALSE;
  END IF;
END $$;

-- ── Drops ────────────────────────────────────────────────────────────────────

DROP TABLE IF EXISTS marketplace_saved_links;

ALTER TABLE marketplace_profiles
  DROP COLUMN IF EXISTS tagline,
  DROP COLUMN IF EXISTS business_phone_country_code;

ALTER TABLE staff
  DROP COLUMN IF EXISTS show_in_online_booking;

-- marketplace_notifications is unused on dev, but the old branch feature/marketplace (June) writes to it.
-- Uncomment once that branch is abandoned:
-- DROP TABLE IF EXISTS marketplace_notifications;

COMMIT;
