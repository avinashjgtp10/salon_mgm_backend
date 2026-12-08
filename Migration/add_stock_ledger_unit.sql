-- The unit of each Stock Ledger quantity, saved with the entry. The database fills it for EVERY insert, so no way of
-- writing the ledger can leave it out. Run by hand. Safe to run again.
-- Entries from before this stay NULL (screens show the product's current unit for them): their unit isn't known.
ALTER TABLE stock_ledger ADD COLUMN IF NOT EXISTS unit VARCHAR(30);

CREATE OR REPLACE FUNCTION stock_ledger_set_unit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.unit IS NULL THEN SELECT measure_unit INTO NEW.unit FROM products WHERE id = NEW.product_id; END IF; RETURN NEW; END $$;

DROP TRIGGER IF EXISTS trg_stock_ledger_set_unit ON stock_ledger;
CREATE TRIGGER trg_stock_ledger_set_unit BEFORE INSERT ON stock_ledger FOR EACH ROW EXECUTE FUNCTION stock_ledger_set_unit();
