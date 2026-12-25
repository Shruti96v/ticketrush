import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';

/**
 * TicketRush k6 Load Test
 *
 * Tests two concurrent patterns against the live API:
 *  1) browse_events (ramping VUs): event listings + live seat map reads (verifies Redis caching)
 *  2) hot_seat_contention (burst): 40 simultaneous VUs attempting to book the EXACT SAME seat
 *
 * Usage:
 *   k6 run -e BASE_URL=http://localhost:4000 loadtest/k6/booking_load.js
 */
const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';
const ADMIN_EMAIL = __ENV.ADMIN_EMAIL || 'admin@ticketrush.dev';
const ADMIN_PASSWORD = __ENV.ADMIN_PASSWORD || 'Admin123!';

const doubleBookingCount = new Counter('double_bookings');
const seatContentionWinners = new Counter('seat_contention_winners');
const seatContentionConflicts = new Counter('seat_contention_conflicts');
const unexpectedErrorRate = new Rate('unexpected_errors');

export const options = {
  scenarios: {
    browse_traffic: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: 30 },
        { duration: '20s', target: 60 },
        { duration: '10s', target: 0 },
      ],
      exec: 'browseScenario',
    },
    hot_seat_race: {
      executor: 'per-vu-iterations',
      vus: 40,
      iterations: 1,
      startTime: '5s',
      exec: 'hotSeatRace',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<400'],
    unexpected_errors: ['rate<0.01'],
    double_bookings: ['count==0'],
    seat_contention_winners: ['count==1'],
  },
};

function login(email, password) {
  const res = http.post(
    `${BASE_URL}/api/v1/auth/login`,
    JSON.stringify({ email, password }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  if (res.status !== 200) {
    throw new Error(`Login failed for ${email}: ${res.status} ${res.body}`);
  }
  return res.json('data.token');
}

export function setup() {
  const adminToken = login(ADMIN_EMAIL, ADMIN_PASSWORD);
  const createEventRes = http.post(
    `${BASE_URL}/api/v1/events`,
    JSON.stringify({
      title: `k6 Flash Sale ${Date.now()}`,
      description: 'Automated load test event',
      venue: 'Benchmark Stadium',
      city: 'Bengaluru',
      category: 'Concert',
      startsAt: new Date(Date.now() + 14 * 86400_000).toISOString(),
      sections: [{ name: 'Flash', priceCents: 199900, rowsCount: 2, seatsPerRow: 10 }],
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
    }
  );

  if (createEventRes.status !== 201) {
    throw new Error(`Failed to create load test event: ${createEventRes.status} ${createEventRes.body}`);
  }

  const eventId = createEventRes.json('data.event.id');
  const seatsRes = http.get(`${BASE_URL}/api/v1/events/${eventId}/seats`);
  const hotSeatId = seatsRes.json('data.seats.0.id');

  // Create 40 distinct test user tokens so per-user rate limits don't collide.
  const userTokens = [];
  const runId = Date.now();
  for (let i = 0; i < 40; i++) {
    const email = `k6-${runId}-${i}@ticketrush.load`;
    const signupRes = http.post(
      `${BASE_URL}/api/v1/auth/signup`,
      JSON.stringify({ name: `k6 User ${i}`, email, password: 'Password123!' }),
      { headers: { 'Content-Type': 'application/json' } }
    );
    if (signupRes.status === 201) {
      userTokens.push(signupRes.json('data.token'));
    }
  }

  return { adminToken, eventId, hotSeatId, userTokens };
}

export function browseScenario(data) {
  const listRes = http.get(`${BASE_URL}/api/v1/events`);
  const listOk = check(listRes, { 'GET /events 200': (r) => r.status === 200 });
  unexpectedErrorRate.add(!listOk);

  const seatRes = http.get(`${BASE_URL}/api/v1/events/${data.eventId}/seats`);
  const seatsOk = check(seatRes, { 'GET /seats 200': (r) => r.status === 200 });
  unexpectedErrorRate.add(!seatsOk);

  sleep(0.2);
}

export function hotSeatRace(data) {
  const token = data.userTokens[(__VU - 1) % data.userTokens.length];
  const res = http.post(
    `${BASE_URL}/api/v1/bookings`,
    JSON.stringify({ eventId: data.eventId, seatIds: [data.hotSeatId] }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (res.status === 201) {
    seatContentionWinners.add(1);
    unexpectedErrorRate.add(false);
  } else if (res.status === 409) {
    seatContentionConflicts.add(1);
    unexpectedErrorRate.add(false);
  } else {
    unexpectedErrorRate.add(true);
  }
}

export function teardown(data) {
  // Verify via admin dashboard that the contested hot seat was booked at most once.
  const res = http.get(`${BASE_URL}/api/v1/events/${data.eventId}/seats`, {
    headers: { Authorization: `Bearer ${data.adminToken}` },
  });
  if (res.status === 200) {
    const seats = res.json('data.seats');
    const hotSeat = seats.find((s) => s.id === data.hotSeatId);
    const bookedOrReserved = hotSeat && (hotSeat.status === 'BOOKED' || hotSeat.status === 'RESERVED');
    const dashRes = http.get(`${BASE_URL}/api/v1/admin/dashboard`, {
      headers: { Authorization: `Bearer ${data.adminToken}` },
    });
    const eventStats =
      dashRes.status === 200
        ? dashRes.json('data.events').find((e) => e.eventId === data.eventId)
        : null;
    const totalActiveForSingleSeatEvent =
      eventStats ? eventStats.bookedSeats + eventStats.reservedSeats : bookedOrReserved ? 1 : 0;

    if (totalActiveForSingleSeatEvent > 1) {
      doubleBookingCount.add(totalActiveForSingleSeatEvent - 1);
    }
    console.log(
      `[teardown] hotSeat=${data.hotSeatId} status=${hotSeat?.status} activeSeats=${totalActiveForSingleSeatEvent} doubleBookings=${Math.max(0, totalActiveForSingleSeatEvent - 1)}`
    );
  }
}
