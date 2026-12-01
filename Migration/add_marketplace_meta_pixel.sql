-- Online Booking > Meta Pixel Tracking: each salon's own Meta Pixel, loaded only
-- on that salon's public booking page.
--
-- meta_pixel_id               digits only (validated in marketplace.validator.ts); NULL = none.
-- meta_pixel_enabled          the salon's on/off switch; the ID is kept while off.
-- meta_pixel_require_consent  TRUE = the booking page asks the visitor before loading
--                             anything from Meta.
--
-- The Pixel ID is public (it is visible in any page that uses it). No access token
-- or other secret is stored here.
--
-- Until this runs, booking pages work as before with no tracking, and saving the
-- setting returns a clear "not available yet" error.
--
-- Safe to re-run.

ALTER TABLE marketplace_profiles
  ADD COLUMN IF NOT EXISTS meta_pixel_id VARCHAR(20),
  ADD COLUMN IF NOT EXISTS meta_pixel_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS meta_pixel_require_consent BOOLEAN NOT NULL DEFAULT TRUE;
