-- WhatsApp AI receptionist, stage 4: one follow-up about an unfinished booking.
-- Run AFTER add_wa_receptionist.sql and add_wa_receptionist_booking.sql.
--
-- Per project policy this file is NOT auto-run; apply it by hand on each environment. Safe to run again.
-- Until it has been run, no follow-up is ever sent.

BEGIN;

-- Its own switch, off by default: this is the only message the assistant sends without being asked.
ALTER TABLE wa_receptionist_settings ADD COLUMN IF NOT EXISTS followup_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- Set when the follow-up for a draft is claimed, so one unfinished booking is followed up once at most.
ALTER TABLE wa_receptionist_booking_drafts ADD COLUMN IF NOT EXISTS followed_up_at TIMESTAMPTZ;

COMMIT;
