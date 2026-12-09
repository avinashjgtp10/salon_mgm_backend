-- Offers shown on a salon's online booking page, added in Online Booking Page > Offers.
CREATE TABLE IF NOT EXISTS marketplace_offers (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  salon_id    UUID NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  name        VARCHAR(100) NOT NULL,
  details     VARCHAR(300) NOT NULL,
  image_url   TEXT,
  valid_from  DATE,
  valid_until DATE,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_marketplace_offers_salon ON marketplace_offers (salon_id);
