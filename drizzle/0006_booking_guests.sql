ALTER TABLE bookings ADD COLUMN guests INTEGER CHECK (guests IN (1, 2, 3));
