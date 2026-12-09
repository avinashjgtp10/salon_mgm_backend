-- Bed names only have to be unique inside a room (so "Bed 1" can exist in every room), not across the whole branch.
-- Run after create_beds.sql. Safe to run twice. Beds with no room still keep a unique name among themselves.
BEGIN;

DROP INDEX IF EXISTS uq_beds_salon_branch_name;

CREATE UNIQUE INDEX IF NOT EXISTS uq_beds_salon_room_name
  ON beds (salon_id, COALESCE(room_id, '00000000-0000-0000-0000-000000000000'::uuid), LOWER(name));

COMMIT;
