-- E-Wallet top-ups can now be paid with a salon's own payment method (Settings > Payment Methods),
-- whose names are up to 40 characters. The column was VARCHAR(20).
ALTER TABLE ewallet_ledger ALTER COLUMN payment_method TYPE VARCHAR(40);
