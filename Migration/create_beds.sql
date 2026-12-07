-- Catalog → Beds (Bed Management).
--
-- Tables: rooms, beds, bed_status_log, bed_bookings. Plus permission keys.
-- Per project policy this file is created but NOT auto-run: apply it by hand against
-- each environment (dev → QA → prod), BEFORE the backend that uses it is deployed.
-- Fully idempotent, safe to re-run.
--
--   rooms           optional grouping of beds inside a branch
--   beds            one row per bed; carries its CURRENT manual status (available / cleaning / maintenance)
--                   "Occupied" is NOT stored: it is derived from an in-progress booking on the bed
--   bed_status_log  append-only history of manual status changes (feeds utilization / maintenance reports)
--   bed_bookings    one row per (appointment service row, bed) time window. Overlap checks and
--                   utilization read this table instead of unpacking appointments.services JSONB.
--
-- Permissions are NOT granted to any role here (owner/admin bypass checks); grant them from
-- Settings → Roles & Permissions.

BEGIN;

CREATE TABLE IF NOT EXISTS rooms (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id    UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  branch_id   UUID REFERENCES branches(id) ON DELETE SET NULL,
  name        VARCHAR(100) NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rooms_salon_branch_name
  ON rooms (salon_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), LOWER(name));

CREATE TABLE IF NOT EXISTS beds (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id    UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  branch_id   UUID REFERENCES branches(id) ON DELETE SET NULL,
  room_id     UUID REFERENCES rooms(id) ON DELETE SET NULL,
  name        VARCHAR(100) NOT NULL,                       -- "Bed 1", "Spa Bed A"
  bed_type    VARCHAR(40) NOT NULL DEFAULT 'spa_bed',      -- spa_bed / massage_bed / facial_bed / other / custom text
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  status      VARCHAR(20) NOT NULL DEFAULT 'available'
                CHECK (status IN ('available','cleaning','maintenance')),
  notes       TEXT,
  created_by  UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_beds_salon_branch_name
  ON beds (salon_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), LOWER(name));
CREATE INDEX IF NOT EXISTS idx_beds_salon_branch ON beds (salon_id, branch_id);
CREATE INDEX IF NOT EXISTS idx_beds_room ON beds (room_id);

CREATE TABLE IF NOT EXISTS bed_status_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id    UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  bed_id      UUID NOT NULL REFERENCES beds(id) ON DELETE CASCADE,
  from_status VARCHAR(20),
  to_status   VARCHAR(20) NOT NULL,
  note        TEXT,
  changed_by  UUID,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bed_status_log_bed ON bed_status_log (bed_id, changed_at DESC);

CREATE TABLE IF NOT EXISTS bed_bookings (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id         UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  bed_id           UUID NOT NULL REFERENCES beds(id) ON DELETE CASCADE,
  appointment_id   UUID NOT NULL,
  service_row_id   TEXT NOT NULL,                          -- id of the row inside appointments.services JSONB
  starts_at        TIMESTAMPTZ NOT NULL,
  ends_at          TIMESTAMPTZ NOT NULL,
  in_progress      BOOLEAN NOT NULL DEFAULT FALSE,         -- true while the service is started and not completed
  completed_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at),
  UNIQUE (appointment_id, service_row_id)
);
CREATE INDEX IF NOT EXISTS idx_bed_bookings_bed_time ON bed_bookings (bed_id, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_bed_bookings_appt ON bed_bookings (appointment_id);

-- Permissions (see add_bed_permission_keys.sql for the key list).
INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on) VALUES
  ('view_beds',               'View Beds',               'See beds, rooms and their availability',                'Catalog', 'Beds', 'view',   'low',    ARRAY[]::text[]),
  ('add_bed',                 'Add Beds',                'Create beds and rooms',                                 'Catalog', 'Beds', 'create', 'medium', ARRAY['view_beds']),
  ('edit_bed',                'Edit Beds',               'Edit beds and rooms, change bed status',                'Catalog', 'Beds', 'edit',   'medium', ARRAY['view_beds']),
  ('delete_bed',              'Delete Beds',             'Delete beds and rooms',                                 'Catalog', 'Beds', 'delete', 'high',   ARRAY['view_beds']),
  ('manage_bed_assignments',  'Manage Bed Assignments',  'Assign or change the bed on an appointment',            'Catalog', 'Beds', 'manage', 'medium', ARRAY['view_beds'])
ON CONFLICT (key) DO NOTHING;

COMMIT;
