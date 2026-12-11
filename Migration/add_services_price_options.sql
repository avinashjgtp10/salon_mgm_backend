-- Time and price options on a service (e.g. 1 hr 5, 2 hr 10). An empty list is an ordinary service.
-- Run BEFORE deploying the backend: creating a service and the public booking page read this column.
ALTER TABLE services ADD COLUMN IF NOT EXISTS price_options JSONB NOT NULL DEFAULT '[]'::jsonb;
