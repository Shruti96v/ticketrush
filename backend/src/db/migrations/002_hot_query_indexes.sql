-- Hot-query indexes tailored to TicketRush read/write paths.

-- Public event listing: filter PUBLISHED upcoming events ordered by start time.
CREATE INDEX IF NOT EXISTS idx_events_status_starts_at
  ON events (status, starts_at ASC);

CREATE INDEX IF NOT EXISTS idx_events_city_status
  ON events (LOWER(city), status);

-- Seat map fetches & counts per event.
CREATE INDEX IF NOT EXISTS idx_seat_sections_event_sort
  ON seat_sections (event_id, sort_order ASC);

CREATE INDEX IF NOT EXISTS idx_seats_event_section_order
  ON seats (event_id, section_id, row_label ASC, seat_number ASC);

CREATE INDEX IF NOT EXISTS idx_seats_event_status
  ON seats (event_id, status);

-- Booking expiry sweeper: tiny partial index containing only PENDING rows.
CREATE INDEX IF NOT EXISTS idx_bookings_pending_expires_at
  ON bookings (expires_at ASC)
  WHERE status = 'PENDING';

-- User's booking history sorted newest-first.
CREATE INDEX IF NOT EXISTS idx_bookings_user_created_at
  ON bookings (user_id, created_at DESC);

-- Admin dashboard aggregation per event.
CREATE INDEX IF NOT EXISTS idx_bookings_event_status
  ON bookings (event_id, status);

-- Fast lookups for active booking seats when releasing or auditing.
CREATE INDEX IF NOT EXISTS idx_booking_seats_booking_id
  ON booking_seats (booking_id);

CREATE INDEX IF NOT EXISTS idx_booking_seats_event_active
  ON booking_seats (event_id)
  WHERE is_active = TRUE;

-- Payment reconciliation lookups.
CREATE INDEX IF NOT EXISTS idx_payments_booking_id
  ON payments (booking_id);

CREATE INDEX IF NOT EXISTS idx_payments_order_id
  ON payments (razorpay_order_id);

-- Notification history per booking.
CREATE INDEX IF NOT EXISTS idx_notifications_booking_id
  ON notifications_log (booking_id, created_at DESC);
