-- Roster planner: build each salon's shift templates from the shifts its staff already work.
-- NOT RUN anywhere. Run AFTER staff_ops_v2_phase3.sql (needs the shift_templates table). Safe to run twice.
--
-- Nothing is moved or changed in staff_schedules: the Roster Planner already reads those rows (weekly and date-specific), so every
-- existing schedule shows in the grid as it is. This only fills the "Pick a shift" list, so owners do not have to retype shifts
-- they already use. One template per distinct start/end time that is a staff member's weekly working shift, named "10:00-19:00".
-- At most 12 per salon (the most used first). A template that already exists (same name) is left alone.

-- Preview first (read only):
--   SELECT s.salon_id, ss.start_time, ss.end_time, COUNT(DISTINCT ss.staff_id) AS staff
--   FROM staff_schedules ss JOIN staff s ON s.id = ss.staff_id
--   WHERE ss.date IS NULL AND ss.is_available = true AND ss.start_time IS NOT NULL AND ss.end_time IS NOT NULL
--   GROUP BY 1, 2, 3 ORDER BY 1, 4 DESC;

INSERT INTO shift_templates (salon_id, name, start_time, end_time, break_minutes)
SELECT salon_id,
       to_char(start_time, 'HH24:MI') || '-' || to_char(end_time, 'HH24:MI'),
       start_time, end_time, 0
FROM (
  SELECT s.salon_id, ss.start_time, ss.end_time,
         ROW_NUMBER() OVER (PARTITION BY s.salon_id ORDER BY COUNT(DISTINCT ss.staff_id) DESC, ss.start_time) AS rank
  FROM staff_schedules ss
  JOIN staff s ON s.id = ss.staff_id
  WHERE ss.date IS NULL
    AND ss.is_available = true
    AND ss.start_time IS NOT NULL
    AND ss.end_time IS NOT NULL
    AND ss.start_time <> ss.end_time
    AND s.is_active = true
  GROUP BY s.salon_id, ss.start_time, ss.end_time
) shifts
WHERE rank <= 12
ON CONFLICT DO NOTHING;
