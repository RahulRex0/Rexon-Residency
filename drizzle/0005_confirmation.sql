ALTER TABLE bookings ADD COLUMN confirmation_token TEXT;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN confirmation_issued_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN confirmation_shown_at INTEGER;
--> statement-breakpoint
CREATE UNIQUE INDEX bookings_confirmation_ix ON bookings(confirmation_token)
  WHERE confirmation_token IS NOT NULL;
