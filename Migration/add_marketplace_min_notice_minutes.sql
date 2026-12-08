-- Minimum booking notice in hours AND minutes. min_notice_hours keeps the whole hours; this holds the extra
-- minutes (0-59). Existing salons keep their notice unchanged. Restart the backend after running it.
ALTER TABLE marketplace_profiles
  ADD COLUMN IF NOT EXISTS min_notice_minutes INTEGER NOT NULL DEFAULT 0;
