-- Super Admin > Plans > Free trial: whether new salon owners get a free trial, and for how many days.
-- Additive and safe to re-run. Apply it by hand to each environment (dev/QA/prod). Until it is applied, the trial stays
-- ON for 7 days and Super Admin cannot change it.
BEGIN;

-- One row at most (id is always TRUE). No row yet = the defaults below.
CREATE TABLE IF NOT EXISTS platform_trial_settings (
  id         BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  days       INTEGER NOT NULL DEFAULT 7 CHECK (days BETWEEN 2 AND 90),
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
