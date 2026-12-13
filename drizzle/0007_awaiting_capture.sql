ALTER TABLE bookings ADD COLUMN awaiting_capture INTEGER CHECK (awaiting_capture IN (0, 1));
