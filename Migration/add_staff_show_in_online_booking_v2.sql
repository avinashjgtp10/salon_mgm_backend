-- Online Booking Page > "Show staff on booking page": the owner picks which staff are shown.
-- Hidden staff are not listed and are not auto-assigned online either.
-- Safe to run when the column already exists (it was dropped-or-kept by an older migration).
-- Existing staff stay visible (default true).
ALTER TABLE staff ADD COLUMN IF NOT EXISTS show_in_online_booking BOOLEAN NOT NULL DEFAULT true;
