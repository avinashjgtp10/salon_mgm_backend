-- Room/Bed Management: room details, room availability, manual staff/client assignment on a bed, and room equipment.
-- Run after create_beds.sql and add_room_floor.sql. Safe to run twice.

BEGIN;

-- Room details (floor comes from add_room_floor.sql) and availability. "Ready" and "Occupied" are worked out from the
-- beds; only "Unavailable" is stored, and an unavailable room's beds cannot be booked.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS room_type          VARCHAR(60);
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS capacity           INTEGER CHECK (capacity IS NULL OR capacity >= 0);
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS description        TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS unavailable        BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS unavailable_reason VARCHAR(200);

-- Who is on a bed right now, set by hand from the board (independent of appointments).
ALTER TABLE beds ADD COLUMN IF NOT EXISTS assigned_staff_id  UUID REFERENCES staff(id)   ON DELETE SET NULL;
ALTER TABLE beds ADD COLUMN IF NOT EXISTS assigned_client_id UUID REFERENCES clients(id) ON DELETE SET NULL;
ALTER TABLE beds ADD COLUMN IF NOT EXISTS assigned_at        TIMESTAMPTZ;

-- Equipment installed in a room.
CREATE TABLE IF NOT EXISTS room_equipment (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id    UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  room_id     UUID NOT NULL REFERENCES rooms(id)  ON DELETE CASCADE,
  name        VARCHAR(120) NOT NULL,
  quantity    INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  condition   VARCHAR(20) NOT NULL DEFAULT 'working' CHECK (condition IN ('working', 'needs_repair', 'out_of_service')),
  installed_on DATE,
  notes       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_room_equipment_room ON room_equipment (room_id);

COMMIT;
