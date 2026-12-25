import bcrypt from 'bcryptjs';
import { pool, closePool, withTransaction } from '../config/db';
import { env } from '../config/env';
import { runMigrations } from './migrate';
import { seatRepository } from '../repositories/seat.repository';
import { cacheService } from '../services/cache.service';
import { closeRedis } from '../config/redis';

async function seed() {
  await runMigrations();

  const adminPasswordHash = await bcrypt.hash('Admin123!', env.BCRYPT_ROUNDS);
  const userPasswordHash = await bcrypt.hash('User1234!', env.BCRYPT_ROUNDS);

  const adminRes = await pool.query<{ id: string }>(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ('TicketRush Admin', 'admin@ticketrush.dev', $1, 'admin')
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [adminPasswordHash]
  );
  const adminId = adminRes.rows[0].id;

  await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ('Demo Fan', 'user@ticketrush.dev', $1, 'user')
     ON CONFLICT (email) DO NOTHING`,
    [userPasswordHash]
  );

  const sampleEvents = [
    {
      title: 'Neon Nights Arena Tour',
      description: 'An electrifying synth-pop and electronic live showcase with full 360-degree stage visuals.',
      venue: 'Indira Gandhi Arena',
      city: 'New Delhi',
      category: 'Concert',
      startsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
      sections: [
        { name: 'VIP', priceCents: 499900, rowsCount: 2, seatsPerRow: 8 },
        { name: 'Gold', priceCents: 249900, rowsCount: 3, seatsPerRow: 10 },
        { name: 'Silver', priceCents: 129900, rowsCount: 3, seatsPerRow: 10 },
      ],
    },
    {
      title: 'Stand-Up Live: Late Night Chaos',
      description: 'Five touring headliners on one stage for an unfiltered 2-hour comedy special.',
      venue: 'NCPA Tata Theatre',
      city: 'Mumbai',
      category: 'Comedy',
      startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      sections: [
        { name: 'Front', priceCents: 199900, rowsCount: 2, seatsPerRow: 8 },
        { name: 'Orchestra', priceCents: 119900, rowsCount: 3, seatsPerRow: 8 },
        { name: 'Balcony', priceCents: 79900, rowsCount: 2, seatsPerRow: 10 },
      ],
    },
    {
      title: 'Bengaluru Tech & AI Summit 2027',
      description: 'Full-day engineering conference covering distributed systems, databases, and applied AI.',
      venue: 'KTPO Convention Centre',
      city: 'Bengaluru',
      category: 'Conference',
      startsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      sections: [
        { name: 'Executive', priceCents: 599900, rowsCount: 2, seatsPerRow: 6 },
        { name: 'Standard', priceCents: 299900, rowsCount: 3, seatsPerRow: 10 },
      ],
    },
  ];

  for (const evt of sampleEvents) {
    const existing = await pool.query<{ id: string }>(
      `SELECT id FROM events WHERE title = $1 LIMIT 1`,
      [evt.title]
    );
    if (existing.rowCount && existing.rowCount > 0) {
      continue;
    }

    await withTransaction(async (client) => {
      const eventRes = await client.query<{ id: string }>(
        `INSERT INTO events (title, description, venue, city, category, starts_at, doors_open_at, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'PUBLISHED', $8)
         RETURNING id`,
        [
          evt.title,
          evt.description,
          evt.venue,
          evt.city,
          evt.category,
          evt.startsAt,
          new Date(new Date(evt.startsAt).getTime() - 60 * 60 * 1000).toISOString(),
          adminId,
        ]
      );
      const eventId = eventRes.rows[0].id;

      for (let i = 0; i < evt.sections.length; i++) {
        const sec = evt.sections[i];
        const section = await seatRepository.createSection(
          {
            eventId,
            name: sec.name,
            priceCents: sec.priceCents,
            rowsCount: sec.rowsCount,
            seatsPerRow: sec.seatsPerRow,
            sortOrder: i,
          },
          client
        );
        await seatRepository.createSeatsForSection(section, client);
      }
    });
  }

  await cacheService.invalidateEventLists();
  await cacheService.invalidateAdminDashboard();

  console.log('Seed completed.');
  console.log('Admin login: admin@ticketrush.dev / Admin123!');
  console.log('User login:  user@ticketrush.dev / User1234!');
}

seed()
  .then(async () => {
    await closeRedis();
    await closePool();
  })
  .catch(async (err) => {
    console.error('Seed failed:', err);
    await closeRedis();
    await closePool();
    process.exit(1);
  });
