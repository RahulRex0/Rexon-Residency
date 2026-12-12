ALTER TABLE bookings ADD COLUMN guest_email_first_attempt_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN guest_email_retry_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN guest_email_sent_at INTEGER;
