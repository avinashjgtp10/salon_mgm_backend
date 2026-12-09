-- Cleaning & Maintenance reminders. Run after create_upkeep.sql, before deploying the backend. Safe to run twice.

BEGIN;

CREATE TABLE IF NOT EXISTS upkeep_settings (
  salon_id                 UUID PRIMARY KEY REFERENCES salons(id) ON DELETE CASCADE,
  enabled                  BOOLEAN NOT NULL DEFAULT TRUE,
  cleaning_before_minutes  INTEGER NOT NULL DEFAULT 0  CHECK (cleaning_before_minutes BETWEEN 0 AND 1440),
  maintenance_before_days  INTEGER NOT NULL DEFAULT 7  CHECK (maintenance_before_days BETWEEN 0 AND 60),
  overdue_repeat_hours     INTEGER NOT NULL DEFAULT 24 CHECK (overdue_repeat_hours BETWEEN 1 AND 168)
);

-- Which round was already reminded, and when its overdue alert last went out (salon's own clock).
ALTER TABLE upkeep_tasks ADD COLUMN IF NOT EXISTS reminded_due       TIMESTAMP;
ALTER TABLE upkeep_tasks ADD COLUMN IF NOT EXISTS overdue_alerted_at TIMESTAMP;

COMMIT;
