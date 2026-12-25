import request from 'supertest';
import { createApp } from '../../src/app';
import { pool, closePool } from '../../src/config/db';
import { redis, closeRedis } from '../../src/config/redis';
import { closeQueues } from '../../src/queues';
import { runMigrations } from '../../src/db/migrate';

const app = createApp();

describe('TicketRush Full Booking Flow Integration', () => {
  let adminToken: string;
  let userToken: string;
  let eventId: string;
  let seatId: string;
  let holdId: string;
  let bookingId: string;

  beforeAll(async () => {
    await runMigrations();
    await redis.flushdb();

    const ts = Date.now();
    const adminSignup = await request(app).post('/api/v1/auth/signup').send({
      name: 'Flow Admin',
      email: `flow-admin-${ts}@ticketrush.test`,
      password: 'Password123!',
    });
    await pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [adminSignup.body.data.user.id]);
    const adminLogin = await request(app).post('/api/v1/auth/login').send({
      email: `flow-admin-${ts}@ticketrush.test`,
      password: 'Password123!',
    });
    adminToken = adminLogin.body.data.token;

    const userSignup = await request(app).post('/api/v1/auth/signup').send({
      name: 'Flow Fan',
      email: `flow-user-${ts}@ticketrush.test`,
      password: 'Password123!',
    });
    userToken = userSignup.body.data.token;
  });

  afterAll(async () => {
    await closeQueues();
    await closeRedis();
    await closePool();
  });

  it('rejects non-admin event creation with 403', async () => {
    const res = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        title: 'Unauthorized Event',
        venue: 'X',
        city: 'Y',
        startsAt: new Date(Date.now() + 86400_000).toISOString(),
        sections: [{ name: 'GA', priceCents: 50000, rowsCount: 1, seatsPerRow: 2 }],
      });
    expect(res.status).toBe(403);
  });

  it('admin creates event with seat map and listings leverage Redis cache', async () => {
    const createRes = await request(app)
      .post('/api/v1/events')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: `Integration Show ${Date.now()}`,
        description: 'End-to-end test show',
        venue: 'Main Hall',
        city: 'Mumbai',
        category: 'Comedy',
        startsAt: new Date(Date.now() + 10 * 86400_000).toISOString(),
        sections: [{ name: 'Gold', priceCents: 150000, rowsCount: 2, seatsPerRow: 3 }],
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.totalSeatsCreated).toBe(6);
    eventId = createRes.body.data.event.id;

    const firstList = await request(app).get('/api/v1/events');
    expect(firstList.status).toBe(200);
    expect(firstList.headers['x-cache']).toBe('MISS');

    const secondList = await request(app).get('/api/v1/events');
    expect(secondList.status).toBe(200);
    expect(secondList.headers['x-cache']).toBe('HIT');
  });

  it('completes hold → book → create order → mock verify → admin dashboard stats', async () => {
    const seatsRes = await request(app).get(`/api/v1/events/${eventId}/seats`);
    expect(seatsRes.status).toBe(200);
    seatId = seatsRes.body.data.seats[0].id;

    // Hold seat
    const holdRes = await request(app)
      .post(`/api/v1/events/${eventId}/holds`)
      .set('Authorization', `Bearer ${userToken}`)
      .send({ seatIds: [seatId] });
    expect(holdRes.status).toBe(201);
    holdId = holdRes.body.data.hold.holdId;

    // Confirm seat map immediately overlays live Redis hold even while cached
    const overlaid = await request(app)
      .get(`/api/v1/events/${eventId}/seats`)
      .set('Authorization', `Bearer ${userToken}`);
    const heldSeat = overlaid.body.data.seats.find((s: { id: string }) => s.id === seatId);
    expect(heldSeat.displayStatus).toBe('HELD');
    expect(heldSeat.heldByMe).toBe(true);

    // Book from hold with Idempotency-Key
    const bookRes = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Idempotency-Key', `idem-flow-${eventId}`)
      .send({ eventId, holdId });
    expect(bookRes.status).toBe(201);
    bookingId = bookRes.body.data.booking.id;

    // Replay returns 200 with same booking ID
    const replayRes = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Idempotency-Key', `idem-flow-${eventId}`)
      .send({ eventId, holdId });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.data.booking.id).toBe(bookingId);

    // Create Razorpay test-mode order
    const orderRes = await request(app)
      .post('/api/v1/payments/create-order')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ bookingId });
    expect(orderRes.status).toBe(201);

    // Complete payment using signed mock verification
    const payRes = await request(app)
      .post('/api/v1/payments/mock-complete')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ bookingId, razorpayOrderId: orderRes.body.data.orderId });
    expect(payRes.status).toBe(200);
    expect(payRes.body.data.booking.status).toBe('CONFIRMED');

    // Admin dashboard reflects revenue and occupancy
    const dashRes = await request(app)
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dashRes.status).toBe(200);
    const eventRow = dashRes.body.data.events.find(
      (e: { eventId: string }) => e.eventId === eventId
    );
    expect(eventRow.bookedSeats).toBe(1);
    expect(eventRow.revenueCents).toBe(150000);
    expect(eventRow.occupancyPct).toBeCloseTo(16.67, 1);
  });
});
