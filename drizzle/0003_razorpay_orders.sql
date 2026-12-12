ALTER TABLE bookings ADD COLUMN order_id TEXT;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN payment_check_at INTEGER;
--> statement-breakpoint
CREATE UNIQUE INDEX bookings_order_ix ON bookings(order_id);
