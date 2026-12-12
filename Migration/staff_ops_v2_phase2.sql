-- Staff operations v2, Phase 2 (self-service): leave types + balances, leave request fields,
-- attendance correction requests, an audit trail for edited days, and the "needs reassigning" list.
-- NOT RUN anywhere. Run on dev, then QA, then prod, BEFORE deploying the matching backend.
-- Safe to run twice (IF NOT EXISTS everywhere).

-- 1. Leave types (per salon). Quota NULL = no limit.
CREATE TABLE IF NOT EXISTS leave_types (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id      UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  days_per_year NUMERIC(5,1),
  is_paid       BOOLEAN NOT NULL DEFAULT TRUE,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order    INT NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS leave_types_salon_name_uq ON leave_types (salon_id, lower(name));

-- Defaults for every existing salon: Casual (12, paid), Sick (6, paid), Unpaid (no limit).
INSERT INTO leave_types (salon_id, name, days_per_year, is_paid, sort_order)
SELECT s.id, v.name, v.quota, v.paid, v.ord
FROM salons s
CROSS JOIN (VALUES ('Casual', 12.0, TRUE, 1), ('Sick', 6.0, TRUE, 2), ('Unpaid', NULL::numeric, FALSE, 3)) AS v(name, quota, paid, ord)
ON CONFLICT DO NOTHING;

-- 2. Leave request fields.
ALTER TABLE staff_leaves DROP CONSTRAINT IF EXISTS staff_leaves_status_check;   -- allow 'cancelled'
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS leave_type_id        UUID REFERENCES leave_types(id);
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS day_part             TEXT NOT NULL DEFAULT 'full';  -- full | first_half | second_half
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS days                 NUMERIC(5,1);
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS unpaid_days          NUMERIC(5,1) NOT NULL DEFAULT 0;  -- part of `days` that is not paid (Unpaid type, or over quota)
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS over_quota           BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS added_by_owner       BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS decided_by           UUID;
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS decided_at           TIMESTAMPTZ;
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS cancel_requested_at  TIMESTAMPTZ;
ALTER TABLE staff_leaves ADD COLUMN IF NOT EXISTS reminder_sent_at     TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS staff_leaves_staff_status_idx ON staff_leaves (staff_id, status);

-- 3. Attendance correction requests ("Fix this day").
CREATE TABLE IF NOT EXISTS attendance_corrections (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id           UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  staff_id           UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  date               DATE NOT NULL,
  original_check_in  TIMESTAMPTZ,
  original_check_out TIMESTAMPTZ,
  requested_check_in  TIMESTAMPTZ,
  requested_check_out TIMESTAMPTZ,
  reason             TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected | cancelled
  decided_by         UUID,
  decided_at         TIMESTAMPTZ,
  reject_reason      TEXT,
  reminder_sent_at   TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS attendance_corrections_salon_status_idx ON attendance_corrections (salon_id, status);

-- 4. Audit trail: attendance_time_edits already keeps the original punches, editor and time of every edit; add the reason.
ALTER TABLE attendance_time_edits ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE attendance_time_edits ADD COLUMN IF NOT EXISTS via TEXT NOT NULL DEFAULT 'owner';   -- owner | correction

-- 5. Bookings that clash with an approved leave wait here until someone reassigns them.
CREATE TABLE IF NOT EXISTS leave_reassignments (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id       UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  leave_id       UUID NOT NULL REFERENCES staff_leaves(id) ON DELETE CASCADE,
  appointment_id UUID NOT NULL,
  staff_id       UUID NOT NULL,
  status         TEXT NOT NULL DEFAULT 'open',      -- open | done
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at    TIMESTAMPTZ,
  UNIQUE (leave_id, appointment_id)
);
CREATE INDEX IF NOT EXISTS leave_reassignments_salon_status_idx ON leave_reassignments (salon_id, status);

-- 6. Owner setting: how many days back staff may ask for a correction (QA P2-15).
ALTER TABLE attendance_settings ADD COLUMN IF NOT EXISTS correction_window_days INT NOT NULL DEFAULT 7;
