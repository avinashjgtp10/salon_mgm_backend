-- Expense module permissions ticket: expenses get their own "Expense" module
-- in Settings -> Roles & Permissions, independent of Cash Management.
--
--   old key (Cash Management)      -> new key (Expense)
--   view_cash_management (copied)  -> view_expenses
--   add_expense                    -> create_expenses
--   edit_expense                   -> edit_expenses
--   delete_expense                 -> delete_expenses
--   export_cash_management_pdf     -> export_expenses_pdf     (copied)
--   export_cash_management_excel   -> export_expenses_excel   (copied)
--   export_cash_management_csv     -> export_expenses_csv     (copied)
--
-- Every existing role grant and staff override is carried over first, so nobody
-- gains or loses access when this runs. "(copied)" keys stay, because the Cash
-- Transaction page still uses them; only add/edit/delete_expense are removed.
--
-- No expense record is touched: this only changes permission tables (and the
-- legacy staff.custom_permissions blob).
--
-- Deploy together with the code that reads the new keys.
-- Run once per environment: a later re-run could copy Cash Management grants made
-- since then onto Expense again. Per project policy this file is NOT auto-run;
-- apply it by hand against each environment (dev/QA/prod) in that order.

BEGIN;

ALTER TABLE permissions ADD COLUMN IF NOT EXISTS display_order INTEGER;

-- 1. New catalog permissions. view_expenses is the module's master switch.
INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on, display_order) VALUES
  ('view_expenses',         'View Expenses',   'See the expense list and expense summary', 'Expense', 'Expense', 'view',   'low',    NULL,                   0),
  ('create_expenses',       'Add Expense',     'Record a new expense',                     'Expense', 'Expense', 'create', 'medium', ARRAY['view_expenses'], 1),
  ('edit_expenses',         'Edit Expense',    'Edit an existing expense',                 'Expense', 'Expense', 'edit',   'medium', ARRAY['view_expenses'], 2),
  ('delete_expenses',       'Delete Expense',  'Permanently delete an expense',            'Expense', 'Expense', 'delete', 'high',   ARRAY['view_expenses'], 3),
  ('export_expenses_pdf',   'Export PDF',      'Download the expense list as PDF',         'Expense', 'Expense', 'view',   'low',    ARRAY['view_expenses'], 4),
  ('export_expenses_excel', 'Export Excel',    'Download the expense list as Excel',       'Expense', 'Expense', 'view',   'low',    ARRAY['view_expenses'], 5),
  ('export_expenses_csv',   'Export CSV',      'Download the expense list as CSV',         'Expense', 'Expense', 'view',   'low',    ARRAY['view_expenses'], 6)
ON CONFLICT (key) DO NOTHING;

-- 2. Carry existing role grants over to the new keys.
WITH key_map (old_key, new_key) AS (VALUES
  ('view_cash_management',         'view_expenses'),
  ('add_expense',                  'create_expenses'),
  ('edit_expense',                 'edit_expenses'),
  ('delete_expense',               'delete_expenses'),
  ('export_cash_management_pdf',   'export_expenses_pdf'),
  ('export_cash_management_excel', 'export_expenses_excel'),
  ('export_cash_management_csv',   'export_expenses_csv')
)
INSERT INTO role_permissions (role_id, permission_key, allowed)
SELECT rp.role_id, m.new_key, rp.allowed
FROM role_permissions rp
JOIN key_map m ON m.old_key = rp.permission_key
ON CONFLICT (role_id, permission_key) DO NOTHING;

-- 3. Same for per-staff overrides.
WITH key_map (old_key, new_key) AS (VALUES
  ('view_cash_management',         'view_expenses'),
  ('add_expense',                  'create_expenses'),
  ('edit_expense',                 'edit_expenses'),
  ('delete_expense',               'delete_expenses'),
  ('export_cash_management_pdf',   'export_expenses_pdf'),
  ('export_cash_management_excel', 'export_expenses_excel'),
  ('export_cash_management_csv',   'export_expenses_csv')
)
INSERT INTO staff_permission_overrides (staff_id, permission_key, allowed, set_by)
SELECT o.staff_id, m.new_key, o.allowed, o.set_by
FROM staff_permission_overrides o
JOIN key_map m ON m.old_key = o.permission_key
ON CONFLICT (staff_id, permission_key) DO NOTHING;

-- 4. Same for staff not yet moved to roles (legacy custom_permissions blob).
--    Existing new-key values (right-hand side of the last ||) win on a re-run.
UPDATE staff
SET custom_permissions =
  jsonb_strip_nulls(jsonb_build_object(
    'view_expenses',         custom_permissions::jsonb -> 'view_cash_management',
    'create_expenses',       custom_permissions::jsonb -> 'add_expense',
    'edit_expenses',         custom_permissions::jsonb -> 'edit_expense',
    'delete_expenses',       custom_permissions::jsonb -> 'delete_expense',
    'export_expenses_pdf',   custom_permissions::jsonb -> 'export_cash_management_pdf',
    'export_expenses_excel', custom_permissions::jsonb -> 'export_cash_management_excel',
    'export_expenses_csv',   custom_permissions::jsonb -> 'export_cash_management_csv'
  ))
  || (custom_permissions::jsonb - 'add_expense' - 'edit_expense' - 'delete_expense')
WHERE custom_permissions::jsonb ?| ARRAY[
  'view_cash_management', 'add_expense', 'edit_expense', 'delete_expense',
  'export_cash_management_pdf', 'export_cash_management_excel', 'export_cash_management_csv'
];

-- 5. Remove the old Expense permissions.
UPDATE permission_audit_log SET permission_key = NULL
WHERE permission_key IN ('add_expense', 'edit_expense', 'delete_expense');
DELETE FROM role_permissions
WHERE permission_key IN ('add_expense', 'edit_expense', 'delete_expense');
DELETE FROM staff_permission_overrides
WHERE permission_key IN ('add_expense', 'edit_expense', 'delete_expense');
DELETE FROM permissions
WHERE key IN ('add_expense', 'edit_expense', 'delete_expense');

-- 6. Cash Management's View switch no longer covers expenses.
UPDATE permissions SET description = 'See the cash register and cash transactions'
WHERE key = 'view_cash_management';

COMMIT;
