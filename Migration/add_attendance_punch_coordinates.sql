-- Where the staff member actually was at each punch.
--
-- Until now attendance stored only check_in_location / check_out_location: a
-- text label the device produced by reverse-geocoding its own fix. That was a
-- deliberate choice, and it turned out to be the wrong one. The label is
-- unverifiable (the server cannot tell "Lakme Salon, Baramati" from any other
-- string), it is often absent (the device geocoder is slow or, on Android
-- without working Play Services, returns nothing, so the punch was saved as
-- bare coordinates in the text field), and it can never answer the question
-- attendance is actually asked: was this person at work?
--
-- Keeping the coordinates answers it, because they can be measured against
-- salons.latitude / salons.longitude. The app already sends latitude and
-- longitude on every punch; the API validated them and threw them away.
--
-- The text columns stay: they still carry older records, and a readable label
-- is useful next to a distance.
-- Per project policy this file is created but NOT auto-run; apply by hand.
BEGIN;
ALTER TABLE attendance
  ADD COLUMN IF NOT EXISTS check_in_latitude   NUMERIC(9,6)
    CHECK (check_in_latitude   BETWEEN -90  AND 90),
  ADD COLUMN IF NOT EXISTS check_in_longitude  NUMERIC(9,6)
    CHECK (check_in_longitude  BETWEEN -180 AND 180),
  ADD COLUMN IF NOT EXISTS check_out_latitude  NUMERIC(9,6)
    CHECK (check_out_latitude  BETWEEN -90  AND 90),
  ADD COLUMN IF NOT EXISTS check_out_longitude NUMERIC(9,6)
    CHECK (check_out_longitude BETWEEN -180 AND 180);
COMMIT;
