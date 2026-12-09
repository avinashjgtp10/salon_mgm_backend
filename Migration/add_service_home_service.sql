-- Home Service on a catalog service: the same service can also be done at the
-- client's address, at its own price. travel_minutes is how long before the
-- appointment time the staff member has to leave.
--
-- Run this BEFORE deploying the backend: creating a service writes these columns.
--
-- Idempotent: safe to run more than once.

ALTER TABLE services
  ADD COLUMN IF NOT EXISTS home_service_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS home_service_price NUMERIC(10,2) CHECK (home_service_price > 0),
  ADD COLUMN IF NOT EXISTS home_service_travel_minutes INTEGER CHECK (home_service_travel_minutes > 0);
