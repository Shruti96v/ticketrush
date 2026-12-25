-- TicketRush initial schema
-- Guarantees final consistency at the PostgreSQL layer even if Redis fails or evicts keys.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$ BEGIN
  CREATE TYPE user_role AS ENUM ('user', 'admin');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE event_status AS ENUM ('DRAFT', 'PUBLISHED', 'CANCELLED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE seat_status AS ENUM ('AVAILABLE', 'RESERVED', 'BOOKED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE booking_status AS ENUM ('PENDING', 'CONFIRMED', 'EXPIRED', 'CANCELLED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE payment_status AS ENUM ('CREATED', 'CAPTURED', 'FAILED', 'REFUND_REQUIRED', 'REFUNDED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(120) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role user_role NOT NULL DEFAULT 'user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title VARCHAR(200) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  venue VARCHAR(200) NOT NULL,
  city VARCHAR(120) NOT NULL,
  category VARCHAR(80) NOT NULL DEFAULT 'Concert',
  image_url TEXT,
  starts_at TIMESTAMPTZ NOT NULL,
  doors_open_at TIMESTAMPTZ,
  status event_status NOT NULL DEFAULT 'PUBLISHED',
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS seat_sections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  rows_count INTEGER NOT NULL CHECK (rows_count BETWEEN 1 AND 26),
  seats_per_row INTEGER NOT NULL CHECK (seats_per_row BETWEEN 1 AND 50),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, name)
);

CREATE TABLE IF NOT EXISTS seats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  section_id UUID NOT NULL REFERENCES seat_sections(id) ON DELETE CASCADE,
  row_label VARCHAR(10) NOT NULL,
  seat_number INTEGER NOT NULL CHECK (seat_number > 0),
  label VARCHAR(32) NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  status seat_status NOT NULL DEFAULT 'AVAILABLE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, section_id, row_label, seat_number)
);

CREATE TABLE IF NOT EXISTS bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_code VARCHAR(32) NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  status booking_status NOT NULL DEFAULT 'PENDING',
  total_amount_cents INTEGER NOT NULL CHECK (total_amount_cents > 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  hold_id VARCHAR(64),
  razorpay_order_id VARCHAR(120) UNIQUE,
  idempotency_key VARCHAR(128),
  expires_at TIMESTAMPTZ NOT NULL,
  confirmed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Junction table linking bookings to seats.
-- is_active stays TRUE while the parent booking is PENDING or CONFIRMED,
-- and flips to FALSE on EXPIRED or CANCELLED so the seat can be re-booked.
CREATE TABLE IF NOT EXISTS booking_seats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  seat_id UUID NOT NULL REFERENCES seats(id) ON DELETE RESTRICT,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (booking_id, seat_id)
);

-- Critical invariant: a single seat can NEVER belong to two active bookings at once.
CREATE UNIQUE INDEX IF NOT EXISTS uq_booking_seats_active_seat
  ON booking_seats (seat_id)
  WHERE is_active = TRUE;

-- Prevent duplicate booking creation when a client retries with the same Idempotency-Key.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bookings_user_idempotency
  ON bookings (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  provider VARCHAR(32) NOT NULL DEFAULT 'razorpay',
  razorpay_order_id VARCHAR(120) NOT NULL,
  razorpay_payment_id VARCHAR(120) UNIQUE,
  razorpay_signature VARCHAR(256),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  status payment_status NOT NULL DEFAULT 'CREATED',
  failure_reason TEXT,
  raw_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Webhook deduplication ledger: duplicate deliveries with the same (provider, event_id)
-- are ignored atomically via INSERT ... ON CONFLICT DO NOTHING.
CREATE TABLE IF NOT EXISTS webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(32) NOT NULL DEFAULT 'razorpay',
  event_id VARCHAR(180) NOT NULL,
  event_type VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  processing_status VARCHAR(32) NOT NULL DEFAULT 'PROCESSING',
  error_message TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, event_id)
);

-- Audit log of queued/sent email notifications for observability & verification.
CREATE TABLE IF NOT EXISTS notifications_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID REFERENCES bookings(id) ON DELETE SET NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  channel VARCHAR(32) NOT NULL DEFAULT 'email',
  type VARCHAR(64) NOT NULL,
  recipient VARCHAR(255) NOT NULL,
  subject VARCHAR(255) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'SENT',
  provider_message_id VARCHAR(255),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
