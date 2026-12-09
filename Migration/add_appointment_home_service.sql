-- Home Service appointments: the staff member travels to the client's address.
-- The departure time is not stored: it is scheduled_at minus travel_minutes.
--
-- Run this BEFORE deploying the backend: creating an appointment writes these columns.
--
-- Idempotent: safe to run more than once.

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS is_home_service BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS home_service_address TEXT,
  ADD COLUMN IF NOT EXISTS home_service_travel_minutes INTEGER CHECK (home_service_travel_minutes > 0);
