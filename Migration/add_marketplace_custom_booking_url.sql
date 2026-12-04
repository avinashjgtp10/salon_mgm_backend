-- Online Booking: the salon's own booking link, e.g. https://liceoutuae.com/booking.
-- That page must embed or redirect to the salon's SalonOx booking page; this column only
-- changes which link SalonOx shows and sends. NULL = the normal SalonOx link.
--
-- Until this runs, every salon keeps the normal link and saving a custom one returns a
-- clear "not available yet" error.
--
-- Safe to re-run.

ALTER TABLE marketplace_profiles
  ADD COLUMN IF NOT EXISTS custom_booking_url VARCHAR(300);
