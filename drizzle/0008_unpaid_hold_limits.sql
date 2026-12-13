ALTER TABLE bookings ADD COLUMN client_key TEXT;
--> statement-breakpoint
CREATE INDEX bookings_unpaid_client_ix
  ON bookings (client_key, status, hold_until, check_in, check_out);
--> statement-breakpoint
CREATE INDEX bookings_unpaid_email_ix
  ON bookings (email, status, hold_until, check_in, check_out);
--> statement-breakpoint
CREATE INDEX bookings_unpaid_active_ix ON bookings (status, hold_until);
--> statement-breakpoint
CREATE INDEX bookings_created_ix ON bookings (created_at);
--> statement-breakpoint
CREATE INDEX bookings_client_created_ix ON bookings (client_key, created_at);
