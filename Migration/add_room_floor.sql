-- Room/Bed Management board: a room can say which floor it is on ("Ground Floor", "First Floor").
-- Run after create_beds.sql. Safe to run twice.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS floor VARCHAR(60);
