-- WhatsApp AI receptionist: per-salon switch, per-chat pause state, and one row per message it handles.
--
-- Per project policy this file is NOT auto-run; apply it by hand on each environment. Safe to run again.
-- Until it has been run the receptionist simply does nothing. It also needs add_ai_assistant.sql and
-- add_salon_ai_credentials.sql (LUNOX).

BEGIN;

CREATE TABLE IF NOT EXISTS wa_receptionist_settings (
    salon_id    UUID        PRIMARY KEY,
    enabled     BOOLEAN     NOT NULL DEFAULT FALSE,
    reply_mode  VARCHAR(20) NOT NULL DEFAULT 'closed_only' CHECK (reply_mode IN ('closed_only', 'always')),
    updated_by  UUID,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wa_receptionist_chats (
    salon_id            UUID        NOT NULL,
    contact_phone       VARCHAR(32) NOT NULL,
    paused_at           TIMESTAMPTZ,                       -- NULL = the assistant may reply
    pause_reason        VARCHAR(20),                       -- 'staff' | 'complaint' | 'payment' | 'human' | 'handoff' | 'limit' | 'stop'
    manual_resume_only  BOOLEAN     NOT NULL DEFAULT FALSE, -- complaints and "stop": never resumes by itself
    last_activity_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(), -- a pause ends after 24 quiet hours
    introduced_at       TIMESTAMPTZ,                       -- when the client was told this is an automated assistant
    PRIMARY KEY (salon_id, contact_phone)
);

CREATE TABLE IF NOT EXISTS wa_receptionist_replies (
    id            UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    salon_id      UUID         NOT NULL,
    contact_phone VARCHAR(32)  NOT NULL,
    inbound_wamid VARCHAR(255) NOT NULL,
    action        VARCHAR(20)  NOT NULL DEFAULT 'pending',  -- 'pending' | 'reply' | 'booking_form' | 'handoff' | 'skipped' | 'failed'
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (salon_id, inbound_wamid)                        -- one answer per client message, even with two servers
);

CREATE INDEX IF NOT EXISTS idx_wa_receptionist_replies_chat  ON wa_receptionist_replies (salon_id, contact_phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_receptionist_replies_salon ON wa_receptionist_replies (salon_id, created_at DESC);

COMMIT;

-- Until the Settings switch exists (step 2b), turn it on for ONE test salon by hand:
--   INSERT INTO wa_receptionist_settings (salon_id, enabled, reply_mode) VALUES ('<salon id>', TRUE, 'always')
--   ON CONFLICT (salon_id) DO UPDATE SET enabled = TRUE, reply_mode = EXCLUDED.reply_mode, updated_at = NOW();
-- Turn it off:   UPDATE wa_receptionist_settings SET enabled = FALSE WHERE salon_id = '<salon id>';
-- Resume chats:  UPDATE wa_receptionist_chats SET paused_at = NULL, pause_reason = NULL, manual_resume_only = FALSE WHERE salon_id = '<salon id>';
-- See activity:  SELECT created_at, contact_phone, action FROM wa_receptionist_replies WHERE salon_id = '<salon id>' ORDER BY created_at DESC LIMIT 20;
