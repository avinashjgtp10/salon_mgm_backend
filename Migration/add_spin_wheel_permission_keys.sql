-- Spin the Wheel permissions: Marketing > Spin the Wheel.
--
--   view_spin_wheel    see campaigns, participants and results
--   manage_spin_wheel  create / edit / publish / pause / delete campaigns
--
-- Redeeming a reward at checkout needs no new key: whoever can bill can redeem.
-- Owners and admins bypass every permission check, so nothing needs granting for
-- them; staff get access only by being granted these keys from Roles.
--
-- Per project policy this file is created but NOT auto-run; apply it by hand
-- against each environment (dev/QA/prod) in that order.

BEGIN;

INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on) VALUES
  ('view_spin_wheel',   'View Spin the Wheel',   'Access Spin the Wheel campaigns, participants and results', 'Marketing', 'Spin the Wheel', 'view',   'low',    ARRAY[]::text[]),
  ('manage_spin_wheel', 'Manage Spin the Wheel', 'Create, edit, publish, pause or delete a campaign',         'Marketing', 'Spin the Wheel', 'manage', 'medium', ARRAY['view_spin_wheel'])
ON CONFLICT (key) DO NOTHING;

COMMIT;
