-- Salon Activity Log (Settings > Activity Log): who added / edited / updated / deleted what, when, and from which IP.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand against each environment,
-- after create_permissions_system_tables.sql. The table is also created automatically on first use
-- (activity-logs.repository.ts), but the permission row below only appears in
-- Settings > Roles & Permissions once this file has been applied. Owners and admins see the log either way.
-- Safe to run more than once.

CREATE TABLE IF NOT EXISTS salon_activity_logs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id     UUID NOT NULL,
  user_id      UUID NOT NULL,
  user_name    VARCHAR(255) NOT NULL,
  user_role    VARCHAR(30),
  action       VARCHAR(10) NOT NULL,
  module       VARCHAR(40) NOT NULL,
  entity_id    TEXT,
  description  VARCHAR(400) NOT NULL,
  ip_address   VARCHAR(64),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE salon_activity_logs ADD COLUMN IF NOT EXISTS ip_address VARCHAR(64);
-- Sign-in, sign-out and file downloads are logged too, so the old 4-value check is replaced.
ALTER TABLE salon_activity_logs DROP CONSTRAINT IF EXISTS salon_activity_logs_action_check;
ALTER TABLE salon_activity_logs ADD CONSTRAINT salon_activity_logs_action_check
  CHECK (action IN ('add','edit','update','delete','login','logout','download'));
CREATE INDEX IF NOT EXISTS idx_salon_activity_logs_salon_date ON salon_activity_logs (salon_id, created_at DESC);

INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on) VALUES
  ('view_activity_logs', 'View Activity Log', 'See who added, edited, updated or deleted records, and when', 'Settings', 'Activity Log', 'view', 'medium', NULL)
ON CONFLICT (key) DO UPDATE SET module = EXCLUDED.module, group_name = EXCLUDED.group_name;
