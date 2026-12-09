BEGIN;
CREATE TABLE IF NOT EXISTS attendance_time_edits (
  id bigserial PRIMARY KEY, salon_id uuid NOT NULL, attendance_id uuid NOT NULL,
  editor_id uuid NOT NULL, edited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  old_in timestamptz, new_in timestamptz, old_out timestamptz, new_out timestamptz
);
CREATE INDEX IF NOT EXISTS attendance_time_edits_record ON attendance_time_edits(salon_id, attendance_id, edited_at DESC);
INSERT INTO permissions (key,name,description,module,group_name,action,risk_level,depends_on)
VALUES ('edit_attendance','Edit attendance times','Correct staff attendance records','Staff','Attendance','manage','medium',ARRAY['view_attendance_list'])
ON CONFLICT (key) DO NOTHING;
CREATE OR REPLACE FUNCTION guard_attendance_sessions() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE break_seconds NUMERIC;
BEGIN
  IF EXISTS (SELECT 1 FROM attendance_breaks WHERE attendance_id = OLD.id) THEN
    IF (NEW.check_in IS DISTINCT FROM OLD.check_in AND COALESCE(current_setting('salonox.attendance_correction', TRUE), '') <> 'on') OR NEW.staff_id <> OLD.staff_id OR NEW.salon_id <> OLD.salon_id OR NEW.date <> OLD.date
      OR NEW.scheduled_start IS DISTINCT FROM OLD.scheduled_start OR NEW.scheduled_end IS DISTINCT FROM OLD.scheduled_end THEN
      RAISE EXCEPTION 'Cannot rewrite attendance with break history';
    END IF;
    IF OLD.check_out IS NOT NULL AND NEW.check_out IS DISTINCT FROM OLD.check_out
      AND COALESCE(current_setting('salonox.attendance_correction', TRUE), '') <> 'on'
      AND NOT (NEW.check_out IS NULL AND COALESCE(current_setting('salonox.attendance_undo', TRUE), '') = 'on') THEN
      RAISE EXCEPTION 'Attendance is already completed';
    END IF;
    IF NEW.check_in IS NULL OR EXISTS (SELECT 1 FROM attendance_breaks WHERE attendance_id=OLD.id AND actual_start < NEW.check_in) THEN
      RAISE EXCEPTION 'Check-in must precede recorded breaks';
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
