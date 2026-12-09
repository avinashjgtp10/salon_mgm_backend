-- Staff > Attendance: undo an accidental Check-In or Check-Out.
-- Additive and safe to re-run. Apply it by hand to each environment (dev/QA/prod) BEFORE deploying the matching backend.
-- Until it is applied, check-in and check-out keep working and Undo is simply not offered.
BEGIN;

-- The activity log. One row per punch: who did it and when, what the attendance record looked like just before and
-- just after, and (if it was undone) who undid it and when. Rows are never deleted by the application.
-- No foreign key to attendance: undoing a first check-in removes that day's record, and the history must stay.
CREATE TABLE IF NOT EXISTS attendance_action_log (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id       UUID NOT NULL,
  staff_id       UUID NOT NULL,
  attendance_id  UUID NOT NULL,
  date           DATE NOT NULL,
  action         TEXT NOT NULL CHECK (action IN ('check_in', 'check_out')),
  source         TEXT NOT NULL,
  performed_by   UUID,
  performed_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  before_state   JSONB,            -- NULL: the punch created the day's record
  after_state    JSONB NOT NULL,
  breaks_changed BOOLEAN NOT NULL DEFAULT FALSE,
  undone_by      UUID,
  undone_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS attendance_action_log_day ON attendance_action_log(salon_id, date, performed_at);
CREATE INDEX IF NOT EXISTS attendance_action_log_record ON attendance_action_log(attendance_id, performed_at);

-- Permission for managers. Owners and admins always may; a staff member only when this is granted in Roles.
INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on) VALUES
  ('undo_attendance', 'Undo Check-In / Check-Out', 'Reverse an accidental staff check-in or check-out', 'Staff', 'Attendance', 'manage', 'medium', ARRAY['view_attendance_list'])
ON CONFLICT (key) DO NOTHING;

-- The same guard as add_attendance_breaks.sql with ONE addition: while an undo is running (a setting that lasts only for
-- that transaction), a completed day that has breaks may be reopened by clearing its check-out. Every other rule stays.
CREATE OR REPLACE FUNCTION guard_attendance_sessions() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE break_seconds NUMERIC;
BEGIN
  IF EXISTS (SELECT 1 FROM attendance_breaks WHERE attendance_id = OLD.id) THEN
    IF NEW.check_in IS DISTINCT FROM OLD.check_in OR NEW.staff_id <> OLD.staff_id OR NEW.salon_id <> OLD.salon_id OR NEW.date <> OLD.date
      OR NEW.scheduled_start IS DISTINCT FROM OLD.scheduled_start OR NEW.scheduled_end IS DISTINCT FROM OLD.scheduled_end THEN
      RAISE EXCEPTION 'Cannot rewrite attendance with break history';
    END IF;
    IF OLD.check_out IS NOT NULL AND NEW.check_out IS DISTINCT FROM OLD.check_out
      AND NOT (NEW.check_out IS NULL AND COALESCE(current_setting('salonox.attendance_undo', TRUE), '') = 'on') THEN
      RAISE EXCEPTION 'Attendance is already completed';
    END IF;
    IF NEW.check_out IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM attendance_breaks WHERE attendance_id = OLD.id AND (actual_end IS NULL OR actual_end >= NEW.check_out)) THEN
        RAISE EXCEPTION 'Finish the break before final checkout';
      END IF;
      SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (actual_end - actual_start))), 0) INTO break_seconds FROM attendance_breaks WHERE attendance_id = OLD.id;
      NEW.hours_worked := ROUND((EXTRACT(EPOCH FROM (NEW.check_out - NEW.check_in)) - break_seconds) / 3600, 2);
    END IF;
  END IF;
  RETURN NEW;
END $$;
COMMIT;
