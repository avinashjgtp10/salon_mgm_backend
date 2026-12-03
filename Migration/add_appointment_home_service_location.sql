-- Home Service: the map pin the client confirmed on the online booking page.
-- All nullable: salon appointments, and Home Services booked by staff or WhatsApp, have no pin.
--
-- Run AFTER add_appointment_home_service.sql and BEFORE deploying the backend.
-- Idempotent: safe to run more than once.

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS home_service_latitude NUMERIC(9,6)
    CHECK (home_service_latitude BETWEEN -90 AND 90),
  ADD COLUMN IF NOT EXISTS home_service_longitude NUMERIC(9,6)
    CHECK (home_service_longitude BETWEEN -180 AND 180),
  -- apartment_number, building_name, street, area, city, state, postal_code, country, landmark, additional_instructions
  ADD COLUMN IF NOT EXISTS home_service_location JSONB,
  -- Set only for a confirmed pin: NULL means not confirmed.
  ADD COLUMN IF NOT EXISTS home_service_location_confirmed_at TIMESTAMPTZ;
