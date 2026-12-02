-- Negative stock. By default a sale that needs more than is in stock is refused. A salon may sell below zero ONLY if
-- it has a row here with allow_negative_stock = TRUE. Run by hand. Safe to run again. Without this table nothing is allowed.
CREATE TABLE IF NOT EXISTS salon_stock_rules (
    salon_id             UUID        PRIMARY KEY REFERENCES salons(id) ON DELETE CASCADE,
    allow_negative_stock BOOLEAN     NOT NULL DEFAULT FALSE,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- To allow it for one salon (put the salon's id in):
-- INSERT INTO salon_stock_rules (salon_id, allow_negative_stock) VALUES ('<salon id>', TRUE)
--   ON CONFLICT (salon_id) DO UPDATE SET allow_negative_stock = TRUE, updated_at = NOW();
