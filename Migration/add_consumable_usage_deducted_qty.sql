-- Consumable usage: how much stock each record really moved.
-- qty is what was USED. deducted_qty is what actually left stock (on a return row: what actually came back); it is less
-- than qty when there wasn't enough stock. Only deducted_qty is ever given back. Run by hand. Safe to run again.
-- Existing rows stay NULL (unknown): they can't be reverted automatically, because guessing could create stock.
ALTER TABLE consumable_usage ADD COLUMN IF NOT EXISTS deducted_qty NUMERIC(12,3);
