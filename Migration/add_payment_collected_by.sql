-- Staff Collection (Settings > Extras): the staff member who collected a payment, chosen in Quick Sale.
-- Optional, so existing payments stay NULL. Run by hand, then restart the backend.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS collected_by_staff_id UUID REFERENCES staff(id) ON DELETE SET NULL;
