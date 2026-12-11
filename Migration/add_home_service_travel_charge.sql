-- Home Service travel charge: one amount per home visit, set in Settings > Extras,
-- shown on the bill as its own line and taxed like a service.
--
-- Run this BEFORE deploying the backend: saving an appointment or a sale writes these columns.
--
-- Idempotent: safe to run more than once.

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS travel_charge NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (travel_charge >= 0);

ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS travel_charge NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (travel_charge >= 0);
