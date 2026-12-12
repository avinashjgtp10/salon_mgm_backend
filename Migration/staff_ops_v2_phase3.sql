-- Staff operations v2, Phase 3 (planning): shift templates, draft + publish roster, cover minimums, salon holidays,
-- setup wizard progress, geofence flags and shift swaps.
-- NOT RUN anywhere. Run on dev, then QA, then prod, BEFORE deploying the matching backend. Safe to run twice.

-- 1. Shift templates ("Evening 15:00-23:00, 30 min break").
CREATE TABLE IF NOT EXISTS shift_templates (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id      UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  start_time    TIME NOT NULL,
  end_time      TIME NOT NULL,
  break_minutes INT NOT NULL DEFAULT 0,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS shift_templates_salon_name_uq ON shift_templates (salon_id, lower(name)) WHERE is_active;

-- 2. Draft roster. Edits land here; nothing reaches staff_schedules (and nobody is told) until Publish.
--    is_off = TRUE is a planned week off. template_id/start/end are copied in so a later template edit does not move a published week.
CREATE TABLE IF NOT EXISTS roster_drafts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id    UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  staff_id    UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  date        DATE NOT NULL,
  template_id UUID REFERENCES shift_templates(id) ON DELETE SET NULL,
  start_time  TIME,
  end_time    TIME,
  is_off      BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by  UUID,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (staff_id, date)
);
CREATE INDEX IF NOT EXISTS roster_drafts_salon_date_idx ON roster_drafts (salon_id, date);

-- 3. Roster settings: minimum staff on each weekday (0 = Sunday) for the cover warning, plus wizard progress.
CREATE TABLE IF NOT EXISTS roster_settings (
  salon_id        UUID PRIMARY KEY REFERENCES salons(id) ON DELETE CASCADE,
  min_cover       JSONB NOT NULL DEFAULT '{}'::jsonb,         -- {"6": 2}  weekday number -> minimum staff
  wizard_step     INT NOT NULL DEFAULT 1,                     -- the step the owner is on (1-5)
  wizard_done     INT NOT NULL DEFAULT 0,                     -- steps finished
  wizard_status   TEXT NOT NULL DEFAULT 'not_started',        -- not_started | in_progress | skipped | completed
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Salon holidays. Paid = counts as a payable day; unpaid = taken off like unpaid leave. Nobody is marked Absent; booking is blocked.
CREATE TABLE IF NOT EXISTS salon_holidays (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id  UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  date      DATE NOT NULL,
  name      TEXT NOT NULL,
  is_paid   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (salon_id, date)
);

-- 5. Geofence: branch radius (metres) and a flag on the punch. A flag never blocks a check-in.
ALTER TABLE branches   ADD COLUMN IF NOT EXISTS geofence_radius_m INT NOT NULL DEFAULT 150;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS location_flag TEXT;                    -- outside_branch | location_unavailable
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS location_distance_m INT;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS location_flag_reviewed_at TIMESTAMPTZ;

-- 6. Shift swaps: A offers a day, B accepts, a manager (or the owner) approves, then the two rosters change.
CREATE TABLE IF NOT EXISTS shift_swaps (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id       UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  offered_by     UUID NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  date           DATE NOT NULL,
  accepted_by    UUID REFERENCES staff(id) ON DELETE CASCADE,
  swap_date      DATE,                                  -- the day the taker gives back (optional: a plain hand-over when NULL)
  status         TEXT NOT NULL DEFAULT 'offered',       -- offered | accepted | approved | rejected | cancelled
  note           TEXT,
  decided_by     UUID,
  decided_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS shift_swaps_salon_status_idx ON shift_swaps (salon_id, status);
