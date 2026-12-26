# TicketRush — High-Concurrency Event Ticket Booking System

**Live Demo:** [ticketrush-sable.vercel.app](https://ticketrush-sable.vercel.app) · **API Health:** [ticketrush-production-848e255f.up.railway.app/health](https://ticketrush-production-848e255f.up.railway.app/health)

TicketRush is a backend-heavy event ticket booking platform built with **Node.js, TypeScript, Express, PostgreSQL, Redis, BullMQ, Docker**, and a **React (Vite)** frontend. It is engineered around a single core invariant: **two users can never book the same seat, even under heavy parallel contention or duplicate payment webhooks.**

---

## Architecture Diagram

```mermaid
flowchart TB
    Client["React Frontend / API Client"] -->|"HTTPS / JSON"| API["Express API (Node.js + TS)"]
    API -->|"Rate Limit · Atomic Holds · Cache"| Redis[("Redis 7")]
    API -->|"ACID Transactions · Row Locks · Constraints"| PG[("PostgreSQL 16")]
    API -->|"Delayed Expiry & Email Jobs"| Bull["BullMQ Queues (Redis)"]
    API -->|"Orders & Signature Verify"| RZP["Razorpay (Test / Mock Mode)"]
    RZP -->|"Webhook (Raw Body HMAC-SHA256)"| API
    Bull --> Worker["BullMQ Worker Process"]
    Worker -->|"Release Expired Bookings & Seats"| PG
    Worker -->|"Clear Hold Keys & Invalidate Cache"| Redis
    Worker -->|"Send Confirmation Email"| Mail["Email Provider / Mock Log"]
```

### Layered Backend Structure (`backend/src/`)

```text
backend/src/
├── config/         # Zod env validation, Postgres pool, Redis clients, Pino logger
├── db/
│   ├── migrations/ # Numbered SQL migrations + hot-query indexes
│   ├── migrate.ts  # Transactional migration runner (tracks schema_migrations)
│   └── seed.ts     # Idempotent demo users & 3 events with seat maps
├── middlewares/    # JWT auth, RBAC, Zod validation, Redis IP+user rate limits, errors
├── repositories/   # Parameterized SQL queries (users, events, seats, bookings, payments, webhooks)
├── services/       # Domain logic (auth, events, cache, atomic Lua holds, bookings, Razorpay, email, admin)
├── controllers/    # Thin HTTP adapters
├── routes/         # Express routers (/api/v1/*)
├── queues/         # BullMQ queue definitions & idempotent jobId helpers
├── workers/        # (Entrypoint: src/worker.ts) expiry + confirmation email processors
└── utils/          # AppError hierarchy, Redis key builders, HMAC/crypto helpers
```

---

## Booking Flow Sequence Diagram

```mermaid
sequenceDiagram
    actor User
    participant API as Express API
    participant Redis as Redis 7
    participant PG as PostgreSQL 16
    participant Bull as BullMQ Worker
    participant RZP as Razorpay

    User->>API: POST /events/:id/holds { seatIds }
    API->>PG: Verify seats exist & are AVAILABLE
    API->>Redis: Atomic Lua SETNX (TTL 300s) for all seats
    Redis-->>API: Hold acquired (holdId)
    API-->>User: 201 Hold created (expiresAt)

    User->>API: POST /bookings { eventId, holdId } + Idempotency-Key
    API->>Redis: Verify hold ownership & live per-seat tokens
    API->>PG: BEGIN
    API->>PG: SELECT * FROM seats ... ORDER BY id ASC FOR UPDATE
    API->>PG: INSERT bookings (PENDING) + booking_seats (is_active=true)
    Note right of PG: Partial UNIQUE index on (seat_id)<br/>WHERE is_active = true
    API->>PG: UPDATE seats SET status = 'RESERVED'
    API->>PG: COMMIT
    API->>Bull: Schedule delayed job (expiry-{bookingId})
    API->>Redis: Invalidate seat map cache
    API-->>User: 201 Booking PENDING

    User->>API: POST /payments/create-order { bookingId }
    API->>RZP: Create order (test or mock mode)
    RZP-->>API: orderId
    API-->>User: 201 { orderId, amountCents, keyId }

    par Client callback & Razorpay webhook
        User->>API: POST /payments/verify (HMAC signature)
    and
        RZP->>API: POST /payments/webhook (raw body HMAC + event_id)
        API->>PG: INSERT webhook_events ON CONFLICT DO NOTHING
        Note right of PG: Duplicate webhook returns 200<br/>with duplicate: true (zero side effects)
    end

    API->>PG: SELECT booking FOR UPDATE → mark CONFIRMED, seats BOOKED
    API->>Redis: Clear hold keys & invalidate seat/admin cache
    API->>Bull: Cancel expiry job + enqueue email (jobId: email-confirm-{bookingId})
    Bull->>PG: Log email delivery in notifications_log

    Note over Bull,PG: If unpaid when hold expires:
    Bull->>PG: Mark booking EXPIRED, is_active=false, seats AVAILABLE
    Bull->>Redis: Clear holds & invalidate seat map cache
```

---

## Key Design Decisions

### Why Redis Hold + PostgreSQL Row Lock (Two-Tier Defense)?
1. **Redis (`SET ... NX EX 300` via atomic Lua script)** handles burst selection traffic in memory with sub-millisecond latency and automatic TTL expiration. Because the Lua script runs atomically on a single Redis thread, requesting `[A1, A2, A3]` either holds **all three** or **none**—zero partial holds.
2. **PostgreSQL (`SELECT ... FOR UPDATE` + partial `UNIQUE` index)** is the **final source of truth**:
   - Even if Redis crashes, restarts, or evicts a key mid-checkout, PostgreSQL physically refuses two active bookings for the same seat via:
     ```sql
     CREATE UNIQUE INDEX uq_booking_seats_active_seat
       ON booking_seats (seat_id)
       WHERE is_active = TRUE;
     ```
   - All multi-seat locks sort by `id ASC` (`ORDER BY id ASC FOR UPDATE`) so concurrent users requesting `[A, B]` and `[B, A]` acquire locks in the same global order and **never deadlock**.

### Live Seat Map Caching Without Stale Hold Races
- Base event seat topology and committed PostgreSQL statuses (`AVAILABLE`, `RESERVED`, `BOOKED`) are cached in Redis (`cache:event:{eventId}:seats`, TTL 30s).
- On every `GET /events/:id/seats`, the API overlays live Redis holds using **one `MGET` call** on `AVAILABLE` seats.
- Result: fast cached reads during flash sales AND immediate visibility the instant another user holds or releases a seat.
- List cache keys are tracked in a Redis `SET` so invalidation runs in $O(k)$ without blocking `KEYS *` scans.

### Idempotency Across Every Boundary
- **Booking creation:** `Idempotency-Key` header backed by a partial unique index `UNIQUE (user_id, idempotency_key)`.
- **Razorpay webhooks:** Mounted with `express.raw()` before `express.json()` so HMAC-SHA256 verifies exact raw bytes, then claimed via `INSERT INTO webhook_events ... ON CONFLICT (provider, event_id) DO NOTHING`.
- **Confirmation emails:** Enqueued with deterministic BullMQ `jobId: email-confirm-{bookingId}` so webhook retries never send duplicate emails.
- **Dual expiry path:** Delayed BullMQ job per booking (`expiry-{bookingId}`) plus a repeatable 60-second safety-net sweeper in case the worker restarts.

---

## Failure Scenarios & Handling

| Failure Scenario | System Behavior |
| --- | --- |
| **Redis crashes / evicts hold keys** | `holdService` degrades gracefully on read/check; PostgreSQL `SELECT ... FOR UPDATE` + partial unique index still block double bookings. |
| **Two users click the same seat at the exact same millisecond** | Atomic Redis Lua script grants hold to 1 user and returns `409 SEAT_HELD` to the other. If both bypass holds directly to `POST /bookings`, PostgreSQL returns `409 SEAT_ALREADY_BOOKED`. |
| **Deadlock risk on `[A, B]` vs `[B, A]`** | Seat IDs are locked in ascending UUID order (`ORDER BY id ASC FOR UPDATE`), eliminating lock-order inversion deadlocks. |
| **Razorpay webhook delivered twice (or concurrently with `/verify`)** | First delivery inserts into `webhook_events` and confirms booking under `SELECT ... FOR UPDATE`. Second delivery hits `ON CONFLICT DO NOTHING` and returns `200 { duplicate: true }`. |
| **Payment succeeds after the 5-minute hold expired** | Booking row lock sees `EXPIRED`/`CANCELLED`; payment is recorded as `REFUND_REQUIRED` instead of resurrecting an already-released seat. |
| **BullMQ worker crashes before delayed job runs** | Repeatable 60-second sweeper scans the tiny partial index `WHERE status = 'PENDING' AND expires_at <= NOW()` and releases stuck bookings. |
| **Traffic spike / abusive client** | Redis-backed fixed-window rate limiter enforces both per-IP and per-user limits (`429` with `Retry-After` header). |

---

## API Endpoints (`/api/v1`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Postgres & Redis readiness probe |
| `POST` | `/api/v1/auth/signup` | Public | Register account (`role: 'user'`) |
| `POST` | `/api/v1/auth/login` | Public | Login and receive JWT |
| `GET` | `/api/v1/auth/me` | User | Current user profile |
| `GET` | `/api/v1/events` | Public | Cached event listing (`search`, `city`, `category`) |
| `GET` | `/api/v1/events/:eventId` | Public | Event detail + seat sections |
| `GET` | `/api/v1/events/:eventId/seats` | Optional | Cached seat map + live Redis hold overlay |
| `POST` | `/api/v1/events/:eventId/holds` | User | Hold seats atomically for 5 minutes |
| `DELETE` | `/api/v1/events/:eventId/holds/:holdId` | User | Release held seats |
| `POST` | `/api/v1/events` | Admin | Create event with seat sections & generated seats |
| `PATCH` | `/api/v1/events/:eventId/status` | Admin | Publish / draft / cancel event |
| `POST` | `/api/v1/bookings` | User | Create `PENDING` booking (`holdId` or `seatIds`) |
| `GET` | `/api/v1/bookings/me` | User | List user's bookings |
| `POST` | `/api/v1/bookings/:bookingId/cancel` | User/Admin | Cancel pending booking & release seats |
| `POST` | `/api/v1/payments/create-order` | User | Create Razorpay order (test or mock mode) |
| `POST` | `/api/v1/payments/verify` | User | Verify Razorpay HMAC signature & confirm booking |
| `POST` | `/api/v1/payments/mock-complete` | User | Complete test checkout when `RAZORPAY_MOCK_MODE=true` |
| `POST` | `/api/v1/payments/webhook` | HMAC | Idempotent Razorpay webhook receiver |
| `GET` | `/api/v1/admin/dashboard` | Admin | Bookings, revenue, occupancy & recent webhooks |

---

## Quick Start (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

Services started:
- **Frontend (React + Nginx):** http://localhost:5173
- **API (Express + TypeScript):** http://localhost:4000
- **Worker (BullMQ Expiry + Email):** background process
- **PostgreSQL 16:** `localhost:5432`
- **Redis 7:** `localhost:6379`

Demo credentials (auto-seeded on startup):
- **Admin:** `admin@ticketrush.dev` / `Admin123!`
- **User:** `user@ticketrush.dev` / `User1234!`

### Running Locally Without Full Docker
```bash
# Start Postgres & Redis only
docker compose up -d postgres redis

# Backend
cd backend && npm install
npm run migrate && npm run seed
npm run dev          # terminal 1: API
npm run dev:worker   # terminal 2: BullMQ worker

# Frontend
cd ../frontend && npm install
npm run dev
```

---

## Testing & Load Testing

### Unit, Integration, and Concurrency Tests
```bash
cd backend
npm run test:unit         # Pure service logic (mocked DB/queues)
npm run test:integration  # End-to-end API flow (requires Postgres + Redis)
npm run test:concurrency  # 25 parallel holds + 25 parallel bookings + [A,B] vs [B,A] deadlock + duplicate webhook test
```

### k6 Load Test
The script at [`loadtest/k6/booking_load.js`](loadtest/k6/booking_load.js) runs two concurrent scenarios:
1. **`browse_traffic`:** Ramps up to 60 VUs hammering `GET /events` and `GET /events/:id/seats`.
2. **`hot_seat_race`:** Fires 40 simultaneous VUs attempting to book the **exact same seat**.

Run against a local stack (disable the IP rate limiter during benchmarking so localhost VUs measure app throughput rather than `429` throttling):

```bash
RATE_LIMIT_DISABLED=true docker-compose up -d api
docker run --rm -i -v "$PWD/loadtest:/loadtest" grafana/k6 run \
  -e BASE_URL=http://host.docker.internal:4000 \
  /loadtest/k6/booking_load.js
docker-compose up -d api
```

### k6 Benchmark Results
Measured on local Docker stack (macOS, `grafana/k6`, 60 ramping browse VUs + 40 simultaneous VUs racing for the same seat, `RATE_LIMIT_DISABLED=true`, `43.2s` run):

| Metric | Target Threshold | Measured Result |
| --- | --- | --- |
| Throughput (`http_reqs`) | — | **305.04 req/s** (13,175 total) |
| Latency — Avg / Median | — | **3.08ms** / **1.97ms** |
| p95 Latency (`http_req_duration`) | `< 400ms` | **5.55ms** |
| Unexpected Error Rate (`unexpected_errors`) | `< 1%` | **0.00%** (0 / 13,130) |
| Hot Seat Race Winners (`201`) | `== 1` | **1** (39 × `409 Conflict`) |
| Double Bookings (`double_bookings`) | `== 0` | **0** (`activeSeats=1`) |

> **Checks:** `13,090 / 13,090` (`100.00%`) succeeded. `http_req_failed` reported `0.29%` (`39 / 13,175`) solely due to the 39 expected `409 Conflict` responses rejecting duplicate racers. (With `RATE_LIMIT_IP_MAX=10000`, the API handled `301.9 req/s` with `10.3ms p95` and `double_bookings = 0` before throttling the final `3,035` requests above 10k/min.)

### Automated Test Results
Run against live PostgreSQL 16 + Redis 7 (`RATE_LIMIT_DISABLED=true`):
- **Unit tests (`npm run test:unit`):** `9 / 9` passed
- **Integration tests (`npm run test:integration`):** `3 / 3` passed
- **Concurrency tests (`npm run test:concurrency`):** `4 / 4` passed (25 parallel holds, 25 parallel bookings, `[A,B]` vs `[B,A]` deadlock prevention, duplicate parallel Razorpay webhooks)

---

## Future Work
- **WebSockets / SSE live seat updates** to push seat hold/release events immediately instead of 5-second polling.
- **Distributed Redis Cluster / Redlock** for multi-region hold availability (keeping PostgreSQL as final authority).
- **Dynamic pricing & promo codes** with coupon redemption ledger.
- **PDF ticket generation with QR codes** attached to confirmation emails via S3/object storage.
- **Observability stack** (Prometheus metrics, OpenTelemetry traces across API → Postgres → Redis → BullMQ, Grafana dashboards).
- **Automated Razorpay refund worker** consuming `REFUND_REQUIRED` payments from late post-expiry webhooks.
