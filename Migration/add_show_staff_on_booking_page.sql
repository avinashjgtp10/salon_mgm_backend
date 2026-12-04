-- Online Booking > Booking Settings > "Show staff on booking page". ON by default, so no salon's page changes.
ALTER TABLE marketplace_profiles ADD COLUMN IF NOT EXISTS show_staff_on_booking_page BOOLEAN NOT NULL DEFAULT TRUE;
