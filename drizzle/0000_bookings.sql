CREATE TABLE bookings (
  reference TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT UNIQUE NOT NULL,
  room TEXT NOT NULL CHECK (room IN ('ac', 'non-ac')),
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  email TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'expired', 'cancelled', 'payment_review')),
  hold_until INTEGER NOT NULL,
  link_id TEXT UNIQUE,
  checkout_url TEXT,
  payment_id TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  CHECK (check_in < check_out)
);
--> statement-breakpoint
CREATE INDEX bookings_room_stay_ix ON bookings (room, status, check_in, check_out);
