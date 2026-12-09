-- Online booking paid with Tabby (Release 2).
--
-- While a client pays on Tabby, their time slot is held by a row here, NOT by an
-- appointment: nothing unpaid ever appears on the calendar, in reports or in reminders.
-- The real appointment is created only after Tabby has captured the payment.
-- The two availability checks (the public slot list and the booking overlap check)
-- read these rows, so a held slot cannot be offered or booked by anyone else.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand against each
-- environment (dev -> QA -> prod), BEFORE deploying the backend.
-- Requires create_tabby_payments.sql.

BEGIN;

CREATE TABLE IF NOT EXISTS online_booking_holds (
  id               UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id         UUID          NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  -- AWAITING_PAYMENT: client is on Tabby. PROCESSING: payment captured, appointment being created.
  -- PAID: appointment created and bill saved. EXPIRED: never paid. REFUNDED: paid but the slot
  -- could not be kept, money returned. FAILED: needs a person (see failure_reason).
  status           VARCHAR(20)   NOT NULL DEFAULT 'AWAITING_PAYMENT',
  -- The exact public booking request the client made (services, staff, time, contact details).
  request          JSONB         NOT NULL,
  scheduled_at     TIMESTAMPTZ   NOT NULL,
  -- One entry per service line: [{ "staff_id": "...", "duration_minutes": 30 }]. Every line starts
  -- at scheduled_at, same as a normal online booking.
  lines            JSONB         NOT NULL,
  travel_minutes   INT           NOT NULL DEFAULT 0,
  amount           NUMERIC(12,2) NOT NULL,
  currency         VARCHAR(10)   NOT NULL DEFAULT 'AED',
  appointment_id   UUID          REFERENCES appointments(id),
  failure_reason   TEXT,
  expires_at       TIMESTAMPTZ   NOT NULL,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT online_booking_holds_status_check
    CHECK (status IN ('AWAITING_PAYMENT', 'PROCESSING', 'PAID', 'EXPIRED', 'REFUNDED', 'FAILED'))
);

CREATE INDEX IF NOT EXISTS idx_online_booking_holds_salon_status
  ON online_booking_holds (salon_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_online_booking_holds_appointment
  ON online_booking_holds (appointment_id) WHERE appointment_id IS NOT NULL;

-- A Tabby payment made for a hold (online channel). One Tabby session per hold.
ALTER TABLE tabby_payments ADD COLUMN IF NOT EXISTS hold_id UUID REFERENCES online_booking_holds(id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_tabby_payments_hold
  ON tabby_payments (hold_id) WHERE hold_id IS NOT NULL;

COMMIT;
