-- WhatsApp AI receptionist, stage 2: booking in chat. Run AFTER add_wa_receptionist.sql.
--
-- Per project policy this file is NOT auto-run; apply it by hand on each environment. Safe to run again.
-- Until it has been run, booking in chat stays unavailable and booking requests get the booking form as before.

BEGIN;

-- Booking in chat has its own switch, off by default.
ALTER TABLE wa_receptionist_settings ADD COLUMN IF NOT EXISTS booking_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- The booking a client is in the middle of making: one per chat, ignored after 30 minutes.
CREATE TABLE IF NOT EXISTS wa_receptionist_booking_drafts (
    salon_id      UUID        NOT NULL,
    contact_phone VARCHAR(32) NOT NULL,
    draft         JSONB       NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (salon_id, contact_phone)
);

COMMIT;
