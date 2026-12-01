-- WhatsApp AI receptionist: the Salon FAQ the owner writes for the assistant to answer from.
-- Run AFTER add_wa_receptionist.sql.
--
-- Per project policy this file is NOT auto-run; apply it by hand on each environment. Safe to run again.
-- Until it has been run, the FAQ box is disabled and everything else works as before.

ALTER TABLE wa_receptionist_settings ADD COLUMN IF NOT EXISTS faq TEXT;
