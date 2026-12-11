-- Live staff location for Home Service bookings.
--
-- One row per position ping sent by the assigned staff member's phone while
-- they travel to the client. The trail is kept (not just the newest point) so
-- the owner's view can show movement towards the address rather than a dot
-- that teleports, and so a disputed visit can be reconstructed afterwards.
--
-- Scope: Home Service only. Nothing writes here for a salon appointment —
-- home-service-tracking.service.ts refuses a ping whose appointment is not
-- is_home_service, and refuses one whose appointment is already finished
-- (paid) or called off (cancelled / no-show / deleted).
--
-- Run AFTER add_appointment_home_service.sql and BEFORE deploying the backend.
-- Idempotent: safe to run more than once.

BEGIN;

CREATE TABLE IF NOT EXISTS home_service_staff_locations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id  UUID NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  -- Denormalised so the owner's query never has to join appointments just to
  -- prove the row belongs to their salon.
  salon_id        UUID NOT NULL,
  -- The user account that sent the ping, not the staff row: this is who was
  -- holding the phone, and it is what the socket auth and the API both carry.
  staff_user_id   UUID NOT NULL,
  latitude        NUMERIC(9,6)  NOT NULL CHECK (latitude  BETWEEN  -90 AND  90),
  longitude       NUMERIC(9,6)  NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  -- Metres of uncertainty reported by the phone; null when it didn't say.
  accuracy_m      NUMERIC(8,2) CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  -- Degrees clockwise from true north, and metres per second. Both optional:
  -- a stationary phone reports neither.
  heading_deg     NUMERIC(6,2) CHECK (heading_deg IS NULL OR heading_deg BETWEEN 0 AND 360),
  speed_mps       NUMERIC(8,2) CHECK (speed_mps IS NULL OR speed_mps >= 0),
  -- When the phone took the reading, which is not when the server stored it:
  -- pings queued through a tunnel or a dead spot arrive late and out of order.
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The only two reads: the newest ping for one booking, and its recent trail.
CREATE INDEX IF NOT EXISTS idx_hs_staff_locations_appointment
  ON home_service_staff_locations (appointment_id, recorded_at DESC);

-- Housekeeping and the salon-wide "who is out on a visit" read.
CREATE INDEX IF NOT EXISTS idx_hs_staff_locations_salon
  ON home_service_staff_locations (salon_id, recorded_at DESC);

COMMIT;

-- Who may watch a staff member travel. Owners and admins always may, as with
-- every other salon-wide read; this key is what lets an owner extend it to a
-- manager. No role or staff grants are inserted, so until an owner grants it
-- only owners/admins can open the live view.
--
-- There is deliberately no key for SENDING a ping: the staff member assigned
-- to the booking is the only account the server accepts one from, and taking
-- that away would not protect anything it does not already protect.
INSERT INTO permissions (key, name, description, module, group_name, action, risk_level, depends_on, display_order) VALUES
  ('view_home_service_tracking',
   'Home Service — Live staff location',
   'See where the assigned staff member is while they travel to a Home Service booking',
   'Calendar', 'Home Service', 'view', 'medium', ARRAY['view_appointment'], 21)
ON CONFLICT (key) DO NOTHING;
