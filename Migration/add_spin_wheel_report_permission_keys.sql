-- View/Download permission keys for the Spin the Wheel Report (GET /api/v1/spin-wheel/report),
-- following add_individual_report_permission_keys.sql: module='Reports', group_name='Marketing',
-- key = view_report_<id>/download_report_<id> where <id> matches ReportDef.id ("spin_wheel") in ReportsPage.tsx.
--
-- Until it is run only owners/admins can open the report. No role or staff grants are inserted.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand against each environment
-- (dev/QA/prod). Idempotent, safe to re-run.

INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on, display_order) VALUES
  ('view_report_spin_wheel',     'Spin the Wheel Report — View',     'View the Spin the Wheel Report',     'Reports', 'Marketing', 'view',   'low',    ARRAY['view_reports_marketing'], 90),
  ('download_report_spin_wheel', 'Spin the Wheel Report — Download', 'Download the Spin the Wheel Report', 'Reports', 'Marketing', 'export', 'medium', ARRAY['view_report_spin_wheel'], 91)
ON CONFLICT (key) DO NOTHING;
