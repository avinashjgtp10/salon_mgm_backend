-- View/Download permission keys for the Home Service Report (POST /api/report/home-service),
-- following add_individual_report_permission_keys.sql: module='Reports', group_name='Appointments',
-- key = view_report_<id>/download_report_<id> where <id> matches ReportDef.id ("home_service") in ReportsPage.tsx.
--
-- Until it is run only owners/admins can open the report. No role or staff grants are inserted.
-- Run by hand against each environment. Idempotent: safe to run again.

INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on, display_order) VALUES
  ('view_report_home_service',     'Home Service Report — View',     'View the Home Service Report',     'Reports', 'Appointments', 'view',   'low',    ARRAY['view_reports_appointments'], 19),
  ('download_report_home_service', 'Home Service Report — Download', 'Download the Home Service Report', 'Reports', 'Appointments', 'export', 'medium', ARRAY['view_report_home_service'], 20)
ON CONFLICT (key) DO NOTHING;
