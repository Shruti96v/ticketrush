import { DbClient, pool } from '../config/db';

export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';

export interface BookingRecord {
  id: string;
  booking_code: string;
  user_id: string;
  event_id: string;
  status: BookingStatus;
  total_amount_cents: number;
  currency: string;
  hold_id: string | null;
  razorpay_order_id: string | null;
  idempotency_key: string | null;
  expires_at: Date;
  confirmed_at: Date | null;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface BookingSeatDetail {
  seat_id: string;
  label: string;
  row_label: string;
  seat_number: number;
  price_cents: number;
  section_name: string;
}

export interface BookingWithDetails extends BookingRecord {
  event_title: string;
  event_venue: string;
  event_city: string;
  event_starts_at: Date;
  user_name?: string;
  user_email?: string;
  seats: BookingSeatDetail[];
}

export interface CreateBookingInput {
  bookingCode: string;
  userId: string;
  eventId: string;
  totalAmountCents: number;
  currency?: string;
  holdId?: string | null;
  idempotencyKey?: string | null;
  expiresAt: Date;
}

export class BookingRepository {
  async create(input: CreateBookingInput, db: DbClient): Promise<BookingRecord> {
    const { rows } = await db.query<BookingRecord>(
      `INSERT INTO bookings
        (booking_code, user_id, event_id, status, total_amount_cents, currency, hold_id, idempotency_key, expires_at)
       VALUES ($1, $2, $3, 'PENDING', $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        input.bookingCode,
        input.userId,
        input.eventId,
        input.totalAmountCents,
        input.currency ?? 'INR',
        input.holdId ?? null,
        input.idempotencyKey ?? null,
        input.expiresAt,
      ]
    );
    return rows[0];
  }

  async attachSeats(
    bookingId: string,
    eventId: string,
    seats: Array<{ id: string; price_cents: number }>,
    db: DbClient
  ): Promise<void> {
    const values: unknown[] = [];
    const placeholders: string[] = [];

    for (const seat of seats) {
      const base = values.length;
      values.push(bookingId, seat.id, eventId, seat.price_cents, true);
      placeholders.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`);
    }

    await db.query(
      `INSERT INTO booking_seats (booking_id, seat_id, event_id, price_cents, is_active)
       VALUES ${placeholders.join(', ')}`,
      values
    );
  }

  async findById(id: string, db: DbClient = pool): Promise<BookingRecord | null> {
    const { rows } = await db.query<BookingRecord>(
      `SELECT * FROM bookings WHERE id = $1 LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  async findByIdForUpdate(id: string, db: DbClient): Promise<BookingRecord | null> {
    const { rows } = await db.query<BookingRecord>(
      `SELECT * FROM bookings WHERE id = $1 LIMIT 1 FOR UPDATE`,
      [id]
    );
    return rows[0] ?? null;
  }

  async findByOrderIdForUpdate(orderId: string, db: DbClient): Promise<BookingRecord | null> {
    const { rows } = await db.query<BookingRecord>(
      `SELECT * FROM bookings WHERE razorpay_order_id = $1 LIMIT 1 FOR UPDATE`,
      [orderId]
    );
    return rows[0] ?? null;
  }

  async findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
    db: DbClient = pool
  ): Promise<BookingRecord | null> {
    const { rows } = await db.query<BookingRecord>(
      `SELECT * FROM bookings WHERE user_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [userId, idempotencyKey]
    );
    return rows[0] ?? null;
  }

  async getSeatIdsForBooking(bookingId: string, db: DbClient = pool): Promise<string[]> {
    const { rows } = await db.query<{ seat_id: string }>(
      `SELECT seat_id FROM booking_seats WHERE booking_id = $1 ORDER BY seat_id ASC`,
      [bookingId]
    );
    return rows.map((r) => r.seat_id);
  }

  async findDetailedById(bookingId: string, db: DbClient = pool): Promise<BookingWithDetails | null> {
    const { rows } = await db.query<BookingWithDetails>(
      `SELECT
         b.*,
         e.title AS event_title,
         e.venue AS event_venue,
         e.city AS event_city,
         e.starts_at AS event_starts_at,
         u.name AS user_name,
         u.email AS user_email,
         COALESCE(
           json_agg(
             json_build_object(
               'seat_id', s.id,
               'label', s.label,
               'row_label', s.row_label,
               'seat_number', s.seat_number,
               'price_cents', bs.price_cents,
               'section_name', sec.name
             ) ORDER BY s.row_label ASC, s.seat_number ASC
           ) FILTER (WHERE s.id IS NOT NULL),
           '[]'::json
         ) AS seats
       FROM bookings b
       INNER JOIN events e ON e.id = b.event_id
       INNER JOIN users u ON u.id = b.user_id
       LEFT JOIN booking_seats bs ON bs.booking_id = b.id
       LEFT JOIN seats s ON s.id = bs.seat_id
       LEFT JOIN seat_sections sec ON sec.id = s.section_id
       WHERE b.id = $1
       GROUP BY b.id, e.id, u.id
       LIMIT 1`,
      [bookingId]
    );
    return rows[0] ?? null;
  }

  async listByUser(userId: string, db: DbClient = pool): Promise<BookingWithDetails[]> {
    const { rows } = await db.query<BookingWithDetails>(
      `SELECT
         b.*,
         e.title AS event_title,
         e.venue AS event_venue,
         e.city AS event_city,
         e.starts_at AS event_starts_at,
         COALESCE(
           json_agg(
             json_build_object(
               'seat_id', s.id,
               'label', s.label,
               'row_label', s.row_label,
               'seat_number', s.seat_number,
               'price_cents', bs.price_cents,
               'section_name', sec.name
             ) ORDER BY s.row_label ASC, s.seat_number ASC
           ) FILTER (WHERE s.id IS NOT NULL),
           '[]'::json
         ) AS seats
       FROM bookings b
       INNER JOIN events e ON e.id = b.event_id
       LEFT JOIN booking_seats bs ON bs.booking_id = b.id
       LEFT JOIN seats s ON s.id = bs.seat_id
       LEFT JOIN seat_sections sec ON sec.id = s.section_id
       WHERE b.user_id = $1
       GROUP BY b.id, e.id
       ORDER BY b.created_at DESC`,
      [userId]
    );
    return rows;
  }

  async setRazorpayOrderId(bookingId: string, orderId: string, db: DbClient): Promise<BookingRecord> {
    const { rows } = await db.query<BookingRecord>(
      `UPDATE bookings
       SET razorpay_order_id = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [bookingId, orderId]
    );
    return rows[0];
  }

  async markConfirmed(bookingId: string, db: DbClient): Promise<BookingRecord> {
    const { rows } = await db.query<BookingRecord>(
      `UPDATE bookings
       SET status = 'CONFIRMED', confirmed_at = NOW(), updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [bookingId]
    );
    return rows[0];
  }

  async markReleased(
    bookingId: string,
    targetStatus: 'EXPIRED' | 'CANCELLED',
    reason: string,
    db: DbClient
  ): Promise<BookingRecord> {
    const { rows } = await db.query<BookingRecord>(
      `UPDATE bookings
       SET status = $2, cancelled_at = NOW(), cancellation_reason = $3, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [bookingId, targetStatus, reason]
    );
    return rows[0];
  }

  async deactivateBookingSeats(bookingId: string, db: DbClient): Promise<void> {
    await db.query(
      `UPDATE booking_seats SET is_active = FALSE WHERE booking_id = $1`,
      [bookingId]
    );
  }

  async findExpiredPendingIds(limit = 100, db: DbClient = pool): Promise<string[]> {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id
       FROM bookings
       WHERE status = 'PENDING' AND expires_at <= NOW()
       ORDER BY expires_at ASC
       LIMIT $1`,
      [limit]
    );
    return rows.map((r) => r.id);
  }

  async getAdminDashboardStats(db: DbClient = pool) {
    const [totalsRes, perEventRes, recentRes] = await Promise.all([
      db.query<{
        total_events: number;
        total_bookings: number;
        confirmed_bookings: number;
        pending_bookings: number;
        expired_bookings: number;
        total_revenue_cents: string;
        total_seats: number;
        booked_seats: number;
      }>(`
        SELECT
          (SELECT COUNT(*)::int FROM events) AS total_events,
          (SELECT COUNT(*)::int FROM bookings) AS total_bookings,
          (SELECT COUNT(*)::int FROM bookings WHERE status = 'CONFIRMED') AS confirmed_bookings,
          (SELECT COUNT(*)::int FROM bookings WHERE status = 'PENDING') AS pending_bookings,
          (SELECT COUNT(*)::int FROM bookings WHERE status = 'EXPIRED') AS expired_bookings,
          (SELECT COALESCE(SUM(total_amount_cents), 0)::bigint FROM bookings WHERE status = 'CONFIRMED') AS total_revenue_cents,
          (SELECT COUNT(*)::int FROM seats) AS total_seats,
          (SELECT COUNT(*)::int FROM seats WHERE status = 'BOOKED') AS booked_seats
      `),
      db.query<{
        event_id: string;
        title: string;
        venue: string;
        city: string;
        starts_at: Date;
        status: string;
        total_seats: number;
        booked_seats: number;
        reserved_seats: number;
        available_seats: number;
        confirmed_bookings: number;
        pending_bookings: number;
        revenue_cents: string;
        occupancy_pct: number;
      }>(`
        SELECT
          e.id AS event_id,
          e.title,
          e.venue,
          e.city,
          e.starts_at,
          e.status,
          COALESCE(seat_stats.total_seats, 0)::int AS total_seats,
          COALESCE(seat_stats.booked_seats, 0)::int AS booked_seats,
          COALESCE(seat_stats.reserved_seats, 0)::int AS reserved_seats,
          COALESCE(seat_stats.available_seats, 0)::int AS available_seats,
          COALESCE(book_stats.confirmed_bookings, 0)::int AS confirmed_bookings,
          COALESCE(book_stats.pending_bookings, 0)::int AS pending_bookings,
          COALESCE(book_stats.revenue_cents, 0)::bigint AS revenue_cents,
          CASE
            WHEN COALESCE(seat_stats.total_seats, 0) = 0 THEN 0
            ELSE ROUND((COALESCE(seat_stats.booked_seats, 0)::numeric / seat_stats.total_seats) * 100, 2)::float
          END AS occupancy_pct
        FROM events e
        LEFT JOIN (
          SELECT
            event_id,
            COUNT(*) AS total_seats,
            COUNT(*) FILTER (WHERE status = 'BOOKED') AS booked_seats,
            COUNT(*) FILTER (WHERE status = 'RESERVED') AS reserved_seats,
            COUNT(*) FILTER (WHERE status = 'AVAILABLE') AS available_seats
          FROM seats
          GROUP BY event_id
        ) seat_stats ON seat_stats.event_id = e.id
        LEFT JOIN (
          SELECT
            event_id,
            COUNT(*) FILTER (WHERE status = 'CONFIRMED') AS confirmed_bookings,
            COUNT(*) FILTER (WHERE status = 'PENDING') AS pending_bookings,
            COALESCE(SUM(total_amount_cents) FILTER (WHERE status = 'CONFIRMED'), 0) AS revenue_cents
          FROM bookings
          GROUP BY event_id
        ) book_stats ON book_stats.event_id = e.id
        ORDER BY e.starts_at ASC
      `),
      db.query(`
        SELECT
          b.id,
          b.booking_code,
          b.status,
          b.total_amount_cents,
          b.currency,
          b.created_at,
          b.confirmed_at,
          e.title AS event_title,
          u.name AS user_name,
          u.email AS user_email
        FROM bookings b
        INNER JOIN events e ON e.id = b.event_id
        INNER JOIN users u ON u.id = b.user_id
        ORDER BY b.created_at DESC
        LIMIT 20
      `),
    ]);

    const totals = totalsRes.rows[0];
    const overallOccupancyPct =
      totals.total_seats > 0
        ? Number(((totals.booked_seats / totals.total_seats) * 100).toFixed(2))
        : 0;

    return {
      totals: {
        totalEvents: totals.total_events,
        totalBookings: totals.total_bookings,
        confirmedBookings: totals.confirmed_bookings,
        pendingBookings: totals.pending_bookings,
        expiredBookings: totals.expired_bookings,
        totalRevenueCents: Number(totals.total_revenue_cents),
        totalSeats: totals.total_seats,
        bookedSeats: totals.booked_seats,
        overallOccupancyPct,
      },
      events: perEventRes.rows.map((row) => ({
        eventId: row.event_id,
        title: row.title,
        venue: row.venue,
        city: row.city,
        startsAt: row.starts_at,
        status: row.status,
        totalSeats: row.total_seats,
        bookedSeats: row.booked_seats,
        reservedSeats: row.reserved_seats,
        availableSeats: row.available_seats,
        confirmedBookings: row.confirmed_bookings,
        pendingBookings: row.pending_bookings,
        revenueCents: Number(row.revenue_cents),
        occupancyPct: row.occupancy_pct,
      })),
      recentBookings: recentRes.rows,
    };
  }
}

export const bookingRepository = new BookingRepository();
