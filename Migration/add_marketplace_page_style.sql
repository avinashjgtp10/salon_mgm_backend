-- Online Booking page style: the overall look of the public booking page,
-- picked in Online Booking > Booking Page Theme next to the colour.
--
--   'luxe'  clean light pages, serif headings, thin lines
--   'noir'  dark pages with the theme colour as the highlight
--   'glass' frosted cards over a light colour wash
--
-- NULL = never picked; the page then uses 'luxe'. Validated in
-- marketplace.validator.ts (validateUpsertPageStyle).
--
-- Until this runs, the public page just shows 'luxe' and saving a style from
-- the settings page returns a clear "not available yet" error.
--
-- Safe to re-run.

ALTER TABLE marketplace_profiles
  ADD COLUMN IF NOT EXISTS page_style VARCHAR(16);
