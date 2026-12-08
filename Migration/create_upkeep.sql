-- Add-ons > Cleaning & Maintenance: recurring tasks and what was done on them.
-- Run on each environment before deploying the backend. Safe to run twice.

BEGIN;

CREATE TABLE IF NOT EXISTS upkeep_tasks (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id       UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  kind           VARCHAR(12) NOT NULL CHECK (kind IN ('cleaning', 'maintenance')),
  title          VARCHAR(120) NOT NULL,
  repeat_every   INTEGER NOT NULL CHECK (repeat_every BETWEEN 1 AND 365),
  repeat_unit    VARCHAR(6) NOT NULL CHECK (repeat_unit IN ('hours', 'days', 'weeks', 'months')),
  next_due       TIMESTAMP NOT NULL,          -- salon's own clock
  staff_ids      UUID[] NOT NULL DEFAULT '{}',
  description    VARCHAR(1000),
  vendor         VARCHAR(160),
  status         VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress')),
  deleted_at     TIMESTAMPTZ,                 -- kept so its history stays readable
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_upkeep_tasks_salon ON upkeep_tasks (salon_id, next_due) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS upkeep_logs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id     UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  task_id      UUID NOT NULL REFERENCES upkeep_tasks(id) ON DELETE CASCADE,
  due_at       TIMESTAMP NOT NULL,
  done_at      TIMESTAMP NOT NULL,
  done_by      UUID,
  cost         NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  note         VARCHAR(1000)
);
CREATE INDEX IF NOT EXISTS idx_upkeep_logs_salon ON upkeep_logs (salon_id, done_at DESC);

COMMIT;
