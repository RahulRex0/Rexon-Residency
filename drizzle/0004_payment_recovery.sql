ALTER TABLE bookings ADD COLUMN order_started_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN capture_reported_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN review_email_first_attempt_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN review_email_retry_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN review_email_sent_at INTEGER;
