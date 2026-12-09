-- The salon's own position on the map, plus the Google place it was picked from.
--
-- The mobile app has been sending latitude, longitude and place_id on salon
-- create/update since the Google-place picker was added, and the API dropped
-- all three because the columns did not exist. Storing them is what lets an
-- attendance punch be reported as a distance from the salon ("14 m from
-- salon") instead of a reverse-geocoded street address, which can never name
-- the salon and is wrong by a building in a crowded lane.
--
-- NUMERIC(9,6) matches the other coordinate columns in this schema: six
-- decimals is about 0.1 m, finer than any phone GPS.
-- Per project policy this file is created but NOT auto-run; apply by hand.
BEGIN;
ALTER TABLE salons
  ADD COLUMN IF NOT EXISTS latitude  NUMERIC(9,6)
    CHECK (latitude  BETWEEN -90  AND 90),
  ADD COLUMN IF NOT EXISTS longitude NUMERIC(9,6)
    CHECK (longitude BETWEEN -180 AND 180),
  -- Google place id for the salon, so the stored position can be refreshed
  -- later without asking the owner to pick the place again.
  ADD COLUMN IF NOT EXISTS place_id VARCHAR(255);
COMMIT;
