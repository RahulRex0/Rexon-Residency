-- Separate from the other application on the same Heroku Postgres resource.
CREATE SCHEMA IF NOT EXISTS rexon;

CREATE TABLE IF NOT EXISTS rexon.bookings (
  reference text PRIMARY KEY,
  idempotency_key text UNIQUE NOT NULL,
  room text NOT NULL CHECK (room IN ('ac', 'non-ac')),
  check_in text NOT NULL,
  check_out text NOT NULL,
  guest_name text NOT NULL,
  email text NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  status text NOT NULL CHECK (status IN ('pending', 'confirmed', 'expired', 'cancelled', 'payment_review')),
  hold_until bigint NOT NULL,
  link_id text UNIQUE,
  checkout_url text,
  payment_id text UNIQUE,
  created_at bigint NOT NULL,
  email_first_attempt_at bigint,
  email_retry_at bigint,
  email_sent_at bigint,
  CHECK (check_in < check_out)
);
CREATE INDEX IF NOT EXISTS bookings_room_stay_ix
  ON rexon.bookings (room, status, check_in, check_out);

ALTER TABLE rexon.bookings
  ADD COLUMN IF NOT EXISTS order_id text,
  ADD COLUMN IF NOT EXISTS payment_check_at bigint;
CREATE UNIQUE INDEX IF NOT EXISTS bookings_order_ix ON rexon.bookings(order_id);

-- Staff and guest messages can be accepted or retried independently.
ALTER TABLE rexon.bookings
  ADD COLUMN IF NOT EXISTS guest_email_first_attempt_at bigint,
  ADD COLUMN IF NOT EXISTS guest_email_retry_at bigint,
  ADD COLUMN IF NOT EXISTS guest_email_sent_at bigint;

ALTER TABLE rexon.bookings
  ADD COLUMN IF NOT EXISTS order_started_at bigint,
  ADD COLUMN IF NOT EXISTS capture_reported_at bigint,
  ADD COLUMN IF NOT EXISTS review_email_first_attempt_at bigint,
  ADD COLUMN IF NOT EXISTS review_email_retry_at bigint,
  ADD COLUMN IF NOT EXISTS review_email_sent_at bigint;

-- A short-lived browser handoff and a durable, single-use confirmation page.
ALTER TABLE rexon.bookings
  ADD COLUMN IF NOT EXISTS confirmation_token text,
  ADD COLUMN IF NOT EXISTS confirmation_issued_at bigint,
  ADD COLUMN IF NOT EXISTS confirmation_shown_at bigint;
CREATE UNIQUE INDEX IF NOT EXISTS bookings_confirmation_ix ON rexon.bookings(confirmation_token)
  WHERE confirmation_token IS NOT NULL;

-- Leave historical reservations without a recorded guest count unchanged.
ALTER TABLE rexon.bookings
  ADD COLUMN IF NOT EXISTS guests smallint CHECK (guests IN (1, 2, 3)),
  ADD COLUMN IF NOT EXISTS client_key text;

CREATE INDEX IF NOT EXISTS bookings_unpaid_client_ix
  ON rexon.bookings (client_key, status, hold_until, check_in, check_out);
CREATE INDEX IF NOT EXISTS bookings_unpaid_email_ix
  ON rexon.bookings (email, status, hold_until, check_in, check_out);
CREATE INDEX IF NOT EXISTS bookings_unpaid_active_ix ON rexon.bookings (status, hold_until);
CREATE INDEX IF NOT EXISTS bookings_created_ix ON rexon.bookings (created_at);
CREATE INDEX IF NOT EXISTS bookings_client_created_ix ON rexon.bookings (client_key, created_at);

ALTER TABLE rexon.bookings
  ADD COLUMN IF NOT EXISTS awaiting_capture smallint CHECK (awaiting_capture IN (0, 1));

CREATE TABLE IF NOT EXISTS rexon.room_capacity (
  room text PRIMARY KEY CHECK (room IN ('ac', 'non-ac')),
  capacity bigint NOT NULL CHECK (capacity BETWEEN 0 AND 9007199254740991)
);

CREATE TABLE IF NOT EXISTS rexon.room_blocks (
  id text PRIMARY KEY,
  room text NOT NULL CHECK (room IN ('ac', 'non-ac')),
  check_in text NOT NULL,
  check_out text NOT NULL,
  units bigint NOT NULL CHECK (units BETWEEN 1 AND 9007199254740991),
  note text NOT NULL,
  CHECK (check_in < check_out)
);
CREATE INDEX IF NOT EXISTS room_blocks_stay_ix ON rexon.room_blocks (room, check_in, check_out);
