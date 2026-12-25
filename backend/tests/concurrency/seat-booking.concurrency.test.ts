import request from 'supertest';
import { createApp } from '../../src/app';
import { pool, closePool } from '../../src/config/db';
import { redis, closeRedis } from '../../src/config/redis';
import { closeQueues } from '../../src/queues';
import { runMigrations } from '../../src/db/migrate';
import { bookingService } from '../../src/services/booking.service';
import { hmacSha256Hex } from '../../src/utils/crypto';
import { env } from '../../src/config/env';

const app = createApp();

async function signupUser(name: string, email: string, password = 'Password123!') {
  const res = await request(app).post('/api/v1/auth/signup').send({ name, email, password });
  return { token: res.body.data.token as string, user: res.body.data.user as { id: string; email: string } };
}

describe('TicketRush Concurrency Guarantee (real PostgreSQL + Redis)', () => {
  let eventId: string;
  let seatIds: string[];
  let userTokens: string[] = [];

  beforeAll(async () => {
    await runMigrations();
    // Clean Redis test state for fresh concurrency runs.
    await redis.flushdb();

    const adminEmail = `conc-admin-${Date.now()}@ticketrush.test`;
    const adminSignup = await signupUser('Concurrency Admin', adminEmail);
    await pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [adminSignup.user.id]);
    const adminLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: adminEmail, password: 'Password123!' });
    const adminToken = adminLogin.body.data.token as string;

    const createEventRes = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: `Concurrency Arena ${Date.now()}`,
        description: 'High contention seat race test event',
        venue: 'Race Lab',
        city: 'Bengaluru',
        category: 'Concert',
        startsAt: new Date(Date.now() + 7 * 86400_000).toISOString(),
        sections: [{ name: 'VIP', priceCents: 250000, rowsCount: 1, seatsPerRow: 5 }],
      });

    expect(createEventRes.status).toBe(201);
    eventId = createEventRes.body.data.event.id;

    const seatMapRes = await request(app).get(`/api/v1/events/${eventId}/seats`);
    expect(seatMapRes.status).toBe(200);
    seatIds = seatMapRes.body.data.seats.map((s: { id: string }) => s.id);
    expect(seatIds.length).toBe(5);

    // Pre-create 25 distinct users so rate limits and auth don't skew contention.
    const suffix = Date.now();
    const signups = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        signupUser(`Racer ${i}`, `racer-${suffix}-${i}@ticketrush.test`)
      )
    );
    userTokens = signups.map((s) => s.token);
  });

  afterAll(async () => {
    await closeQueues();
    await closeRedis();
    await closePool();
  });

  it('allows ONLY 1 of 25 parallel hold requests for the exact same seat', async () => {
    const targetSeat = seatIds[0];
    const results = await Promise.all(
      userTokens.map((token) =>
        request(app)
          .post(`/api/v1/events/${eventId}/holds`)
          .set('Authorization', `Bearer ${token}`)
          .send({ seatIds: [targetSeat] })
      )
    );

    const winners = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);

    expect(winners).toHaveLength(1);
    expect(conflicts).toHaveLength(24);
  });

  it('allows ONLY 1 of 25 parallel direct booking requests for the exact same seat (DB lock + partial unique index)', async () => {
    const targetSeat = seatIds[1];
    const results = await Promise.all(
      userTokens.map((token) =>
        request(app)
          .post('/api/v1/bookings')
          .set('Authorization', `Bearer ${token}`)
          .send({ eventId, seatIds: [targetSeat] })
      )
    );

    const winners = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);

    expect(winners).toHaveLength(1);
    expect(conflicts).toHaveLength(24);

    // Verify PostgreSQL invariant directly.
    const { rows } = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM booking_seats WHERE seat_id = $1 AND is_active = TRUE`,
      [targetSeat]
    );
    expect(rows[0].cnt).toBe(1);
  });

  it('prevents deadlocks on overlapping reversed seat orders [A, B] vs [B, A]', async () => {
    const [seatA, seatB] = [seatIds[2], seatIds[3]];
    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/v1/bookings')
        .set('Authorization', `Bearer ${userTokens[0]}`)
        .send({ eventId, seatIds: [seatA, seatB] }),
      request(app)
        .post('/api/v1/bookings')
        .set('Authorization', `Bearer ${userTokens[1]}`)
        .send({ eventId, seatIds: [seatB, seatA] }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const { rows } = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM booking_seats WHERE seat_id = ANY($1::uuid[]) AND is_active = TRUE`,
      [[seatA, seatB]]
    );
    expect(rows[0].cnt).toBe(2); // Exactly one booking owning both seats
  });

  it('handles duplicate payment webhooks idempotently and allows seat re-booking after expiry', async () => {
    const targetSeat = seatIds[4];

    // 1. User 0 books seat 4
    const bookRes = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${userTokens[0]}`)
      .send({ eventId, seatIds: [targetSeat] });
    expect(bookRes.status).toBe(201);
    const firstBookingId = bookRes.body.data.booking.id as string;

    // 2. Simulate expiry by moving expires_at into the past and invoking expiry logic
    await pool.query(`UPDATE bookings SET expires_at = NOW() - INTERVAL '10 seconds' WHERE id = $1`, [
      firstBookingId,
    ]);
    const didExpire = await bookingService.expireBookingIfUnpaid(firstBookingId);
    expect(didExpire).toBe(true);

    // 3. Seat 4 is now AVAILABLE again; User 1 books it
    const rebookRes = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${userTokens[1]}`)
      .send({ eventId, seatIds: [targetSeat] });
    expect(rebookRes.status).toBe(201);
    const secondBookingId = rebookRes.body.data.booking.id as string;

    // 4. Create Razorpay order
    const orderRes = await request(app)
      .post('/api/v1/payments/create-order')
      .set('Authorization', `Bearer ${userTokens[1]}`)
      .send({ bookingId: secondBookingId });
    expect(orderRes.status).toBe(201);
    const orderId = orderRes.body.data.orderId as string;

    // 5. Deliver the SAME signed webhook TWICE in parallel
    const webhookPayload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: `pay_wh_${Date.now()}`,
            order_id: orderId,
            amount: 250000,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    });
    const webhookSig = hmacSha256Hex(Buffer.from(webhookPayload), env.RAZORPAY_WEBHOOK_SECRET);
    const eventIdHeader = `evt_dup_${Date.now()}`;

    const [wh1, wh2] = await Promise.all([
      request(app)
        .post('/api/v1/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', webhookSig)
        .set('X-Razorpay-Event-Id', eventIdHeader)
        .send(webhookPayload),
      request(app)
        .post('/api/v1/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', webhookSig)
        .set('X-Razorpay-Event-Id', eventIdHeader)
        .send(webhookPayload),
    ]);

    expect(wh1.status).toBe(200);
    expect(wh2.status).toBe(200);
    const duplicates = [wh1.body.data.duplicate, wh2.body.data.duplicate].filter(Boolean);
    expect(duplicates).toHaveLength(1);

    const bookingCheck = await pool.query<{ status: string }>(
      `SELECT status FROM bookings WHERE id = $1`,
      [secondBookingId]
    );
    expect(bookingCheck.rows[0].status).toBe('CONFIRMED');

    const activeSeatCheck = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM booking_seats WHERE seat_id = $1 AND is_active = TRUE`,
      [targetSeat]
    );
    expect(activeSeatCheck.rows[0].cnt).toBe(1);
  });
});
