import { DbClient, pool } from '../config/db';

export type EventStatus = 'DRAFT' | 'PUBLISHED' | 'CANCELLED';

export interface EventRecord {
  id: string;
  title: string;
  description: string;
  venue: string;
  city: string;
  category: string;
  image_url: string | null;
  starts_at: Date;
  doors_open_at: Date | null;
  status: EventStatus;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface EventSummaryRecord extends EventRecord {
  total_seats: number;
  available_seats: number;
  min_price_cents: number;
  max_price_cents: number;
}

export interface CreateEventInput {
  title: string;
  description: string;
  venue: string;
  city: string;
  category: string;
  imageUrl?: string | null;
  startsAt: string;
  doorsOpenAt?: string | null;
  status?: EventStatus;
  createdBy: string;
}

export interface ListEventsFilter {
  city?: string;
  category?: string;
  search?: string;
  status?: EventStatus;
  includeAllStatuses?: boolean;
  limit?: number;
  offset?: number;
}

export class EventRepository {
  async create(input: CreateEventInput, db: DbClient = pool): Promise<EventRecord> {
    const { rows } = await db.query<EventRecord>(
      `INSERT INTO events
        (title, description, venue, city, category, image_url, starts_at, doors_open_at, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.title,
        input.description,
        input.venue,
        input.city,
        input.category,
        input.imageUrl ?? null,
        input.startsAt,
        input.doorsOpenAt ?? null,
        input.status ?? 'PUBLISHED',
        input.createdBy,
      ]
    );
    return rows[0];
  }

  async findById(id: string, db: DbClient = pool): Promise<EventSummaryRecord | null> {
    const { rows } = await db.query<EventSummaryRecord>(
      `SELECT
         e.*,
         COUNT(s.id)::int AS total_seats,
         COUNT(s.id) FILTER (WHERE s.status = 'AVAILABLE')::int AS available_seats,
         COALESCE(MIN(s.price_cents), 0)::int AS min_price_cents,
         COALESCE(MAX(s.price_cents), 0)::int AS max_price_cents
       FROM events e
       LEFT JOIN seats s ON s.event_id = e.id
       WHERE e.id = $1
       GROUP BY e.id
       LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  async list(filter: ListEventsFilter = {}, db: DbClient = pool): Promise<EventSummaryRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (!filter.includeAllStatuses) {
      params.push(filter.status ?? 'PUBLISHED');
      conditions.push(`e.status = $${params.length}`);
    } else if (filter.status) {
      params.push(filter.status);
      conditions.push(`e.status = $${params.length}`);
    }

    if (filter.city) {
      params.push(filter.city);
      conditions.push(`LOWER(e.city) = LOWER($${params.length})`);
    }

    if (filter.category) {
      params.push(filter.category);
      conditions.push(`LOWER(e.category) = LOWER($${params.length})`);
    }

    if (filter.search) {
      params.push(`%${filter.search}%`);
      conditions.push(
        `(e.title ILIKE $${params.length} OR e.venue ILIKE $${params.length} OR e.city ILIKE $${params.length})`
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 100);
    const offset = Math.max(filter.offset ?? 0, 0);

    params.push(limit);
    const limitParam = params.length;
    params.push(offset);
    const offsetParam = params.length;

    const { rows } = await db.query<EventSummaryRecord>(
      `SELECT
         e.*,
         COUNT(s.id)::int AS total_seats,
         COUNT(s.id) FILTER (WHERE s.status = 'AVAILABLE')::int AS available_seats,
         COALESCE(MIN(s.price_cents), 0)::int AS min_price_cents,
         COALESCE(MAX(s.price_cents), 0)::int AS max_price_cents
       FROM events e
       LEFT JOIN seats s ON s.event_id = e.id
       ${whereClause}
       GROUP BY e.id
       ORDER BY e.starts_at ASC
       LIMIT $${limitParam} OFFSET $${offsetParam}`,
      params
    );

    return rows;
  }

  async updateStatus(
    eventId: string,
    status: EventStatus,
    db: DbClient = pool
  ): Promise<EventRecord | null> {
    const { rows } = await db.query<EventRecord>(
      `UPDATE events
       SET status = $2, updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [eventId, status]
    );
    return rows[0] ?? null;
  }
}

export const eventRepository = new EventRepository();
