-- View/Download permission keys for the Staff Absent Report (Reports > Staff). The report reads the existing
-- GET /api/v1/attendance/range endpoint, which now also accepts view_report_staff_absent_report.
-- Follows add_individual_report_permission_keys.sql: module='Reports', group_name='Staff',
-- key = view_report_<id>/download_report_<id> where <id> matches ReportDef.id ("staff_absent_report") in ReportsPage.tsx.
--
-- Until it is run only owners/admins can open the report. No role or staff grants are inserted.
-- Run by hand against each environment. Idempotent: safe to run again.

INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on) VALUES
  ('view_report_staff_absent_report',     'Staff Absent Report — View',     'View the Staff Absent Report',     'Reports', 'Staff', 'view',   'low',    ARRAY['view_reports_staff']),
  ('download_report_staff_absent_report', 'Staff Absent Report — Download', 'Download the Staff Absent Report', 'Reports', 'Staff', 'export', 'medium', ARRAY['view_report_staff_absent_report'])
ON CONFLICT (key) DO NOTHING;
