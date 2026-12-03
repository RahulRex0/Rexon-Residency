CREATE TABLE room_capacity (
  room TEXT PRIMARY KEY NOT NULL CHECK (room IN ('ac', 'non-ac')),
  capacity INTEGER NOT NULL CHECK (capacity >= 0)
);
--> statement-breakpoint
CREATE TABLE room_blocks (
  id TEXT PRIMARY KEY NOT NULL,
  room TEXT NOT NULL CHECK (room IN ('ac', 'non-ac')),
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  units INTEGER NOT NULL CHECK (units > 0),
  note TEXT NOT NULL,
  CHECK (check_in < check_out)
);
--> statement-breakpoint
CREATE INDEX room_blocks_stay_ix ON room_blocks (room, check_in, check_out);
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN email_first_attempt_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN email_retry_at INTEGER;
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN email_sent_at INTEGER;
