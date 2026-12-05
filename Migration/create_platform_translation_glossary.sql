-- "Do Not Translate" word list: words that stay in English in every language. Edited in Super Admin > Translation Words.
-- One row. With no row, the default list in src/config/glossary.ts applies. Run once per environment.

CREATE TABLE IF NOT EXISTS platform_translation_glossary (
  id         BOOLEAN     PRIMARY KEY DEFAULT TRUE CHECK (id),   -- the CHECK keeps this a single-row table
  terms      JSONB       NOT NULL,                              -- ["Dashboard", "Invoice", ...]
  updated_by UUID        REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
