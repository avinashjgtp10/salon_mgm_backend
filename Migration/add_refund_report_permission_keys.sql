-- View/Download permission keys for the Refunds Report
-- (GET /api/v1/refunds/report), following add_individual_report_permission_keys.sql:
-- module='Reports', group_name='Sales', key = view_report_<id>/download_report_<id>
-- where <id> matches ReportDef.id ("refunds") in ReportsPage.tsx.
--
-- Run after add_refunds.sql. Until it is run only owners/admins can open the
-- report. No role or staff grants are inserted.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev/QA/prod) in that order. Idempotent — safe to
-- re-run.

INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on, display_order) VALUES
  ('view_report_refunds',     'Refunds Report — View',     'View the Refunds Report',     'Reports', 'Sales', 'view',   'low',    ARRAY['view_reports_sales'], 17),
  ('download_report_refunds', 'Refunds Report — Download', 'Download the Refunds Report', 'Reports', 'Sales', 'export', 'medium', ARRAY['view_report_refunds'], 18)
ON CONFLICT (key) DO NOTHING;
