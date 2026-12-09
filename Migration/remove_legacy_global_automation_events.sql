-- Removes the five legacy "global template" WhatsApp automations:
--   we_miss_you_30d, we_miss_you_60d, we_miss_you_90d, new_year_campaign, pending_payment_reminder
--
-- They used ONE shared template row (salon_id IS NULL), but every send goes out through the salon's own Meta
-- account, where that template never existed, so every send failed. The code that queued and sent them is gone
-- (daily job, New Year seeding, the admin template endpoints, the Group B preview).
--
-- What this does:
--   * deletes rows that are still waiting to go out (SCHEDULED / SENDING), so nothing is sent after the deploy
--   * deletes the shared global template rows
--   * deletes each salon's on/off setting for these events
-- What it keeps on purpose:
--   * rows that were already SENT / FAILED / SKIPPED / CANCELLED, and the automation logs: they are history,
--     and the History screens still show them with a proper name
--   * the event_type CHECK on wa_scheduled_messages: tightening it would fail while those history rows exist
--
-- Safe to run before or after the backend deploy. Idempotent. NOT run by anyone yet.

BEGIN;

DELETE FROM wa_scheduled_messages
WHERE event_type IN ('we_miss_you_30d', 'we_miss_you_60d', 'we_miss_you_90d', 'new_year_campaign', 'pending_payment_reminder')
  AND status IN ('SCHEDULED', 'SENDING');

DELETE FROM wa_automation_templates
WHERE salon_id IS NULL
  AND event_type IN ('we_miss_you_30d', 'we_miss_you_60d', 'we_miss_you_90d', 'new_year_campaign', 'pending_payment_reminder');

DELETE FROM wa_salon_automation_settings
WHERE event_type IN ('we_miss_you_30d', 'we_miss_you_60d', 'we_miss_you_90d', 'new_year_campaign', 'pending_payment_reminder');

COMMIT;
