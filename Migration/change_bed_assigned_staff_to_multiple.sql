-- A bed can have several staff assigned by hand (no limit), still one client. Replaces beds.assigned_staff_id (one staff)
-- with beds.assigned_staff_ids (a list), carrying over any staff already assigned. Run after add_room_management.sql.
-- Safe to run twice.
BEGIN;

ALTER TABLE beds ADD COLUMN IF NOT EXISTS assigned_staff_ids UUID[] NOT NULL DEFAULT '{}';

-- Carry over the single staff member each bed had (only while the old column still exists).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'beds' AND column_name = 'assigned_staff_id') THEN
    UPDATE beds SET assigned_staff_ids = ARRAY[assigned_staff_id] WHERE assigned_staff_id IS NOT NULL AND assigned_staff_ids = '{}';
    ALTER TABLE beds DROP COLUMN assigned_staff_id;
  END IF;
END $$;

COMMIT;
