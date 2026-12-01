-- Online booking page counts (Apps > Meta Pixel Ads > Booking page results).
-- One row per visit to a salon's public booking page, with the time each step was first reached.
-- No customer details, IP address or page address is stored. visit_id is a random ID made by the page.
-- Safe to run more than once. Until it runs, booking pages work as before and nothing is counted.

CREATE TABLE IF NOT EXISTS booking_page_visits (
    salon_id       UUID        NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
    visit_id       UUID        NOT NULL,
    first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    services_at    TIMESTAMPTZ,
    confirm_at     TIMESTAMPTZ,
    booked_at      TIMESTAMPTZ,
    appointment_id UUID,
    from_meta_ad   BOOLEAN     NOT NULL DEFAULT FALSE,
    PRIMARY KEY (salon_id, visit_id)
);

CREATE INDEX IF NOT EXISTS idx_booking_page_visits_salon_seen
    ON booking_page_visits (salon_id, first_seen_at);
