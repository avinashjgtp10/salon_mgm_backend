-- A template used by past campaigns could never be deleted: wa_campaigns.template_id is NOT NULL while its foreign key
-- says ON DELETE SET NULL. Past campaigns keep their results and show a dash for the template. Safe to re-run.
ALTER TABLE wa_campaigns ALTER COLUMN template_id DROP NOT NULL;
