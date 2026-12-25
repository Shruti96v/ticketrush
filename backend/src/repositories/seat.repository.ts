import { DbClient, pool } from '../config/db';

export type SeatStatus = 'AVAILABLE' | 'RESERVED' | 'BOOKED';

export interface SeatSectionRecord {
  id: string;
  event_id: string;
  name: string;
  price_cents: number;
  rows_count: number;
  seats_per_row: number;
  sort_order: number;
  created_at: Date;
}

export interface SeatRecord {
  id: string;
  event_id: string;
  section_id: string;
  row_label: string;
  seat_number: number;
  label: string;
  price_cents: number;
  status: SeatStatus;
  created_at: Date;
  updated_at: Date;
}

export interface CreateSectionInput {
  eventId: string;
  name: string;
  priceCents: number;
  rowsCount: number;
  seatsPerRow: number;
  sortOrder: number;
}

export class SeatRepository {
  async createSection(input: CreateSectionInput, db: DbClient): Promise<SeatSectionRecord> {
    const { rows } = await db.query<SeatSectionRecord>(
      `INSERT INTO seat_sections (event_id, name, price_cents, rows_count, seats_per_row, sort_order)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        input.eventId,
        input.name,
        input.priceCents,
        input.rowsCount,
        input.seatsPerRow,
        input.sortOrder,
      ]
    );
    return rows[0];
  }

  /**
   * Bulk-generates seats for a section in one parameterized INSERT to avoid N+1 round trips.
   */
  async createSeatsForSection(section: SeatSectionRecord, db: DbClient): Promise<SeatRecord[]> {
    const values: unknown[] = [];
    const placeholders: string[] = [];

    for (let r = 0; r < section.rows_count; r++) {
      const rowLabel = String.fromCharCode(65 + r); // A, B, C, ...
      for (let num = 1; num <= section.seats_per_row; num++) {
        const label = `${section.name.toUpperCase().slice(0, 3)}-${rowLabel}${num}`;
        const base = values.length;
        values.push(section.event_id, section.id, rowLabel, num, label, section.price_cents);
        placeholders.push(
          `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6})`
        );
      }
    }

    if (placeholders.length === 0) return [];

    const { rows } = await db.query<SeatRecord>(
      `INSERT INTO seats (event_id, section_id, row_label, seat_number, label, price_cents)
       VALUES ${placeholders.join(', ')}
       RETURNING *`,
      values
    );
    return rows;
  }

  async findSectionsByEvent(eventId: string, db: DbClient = pool): Promise<SeatSectionRecord[]> {
    const { rows } = await db.query<SeatSectionRecord>(
      `SELECT * FROM seat_sections WHERE event_id = $1 ORDER BY sort_order ASC, name ASC`,
      [eventId]
    );
    return rows;
  }

  async findSeatsByEvent(eventId: string, db: DbClient = pool): Promise<SeatRecord[]> {
    const { rows } = await db.query<SeatRecord>(
      `SELECT s.*
       FROM seats s
       INNER JOIN seat_sections sec ON sec.id = s.section_id
       WHERE s.event_id = $1
       ORDER BY sec.sort_order ASC, s.row_label ASC, s.seat_number ASC`,
      [eventId]
    );
    return rows;
  }

  async findByIds(eventId: string, seatIds: string[], db: DbClient = pool): Promise<SeatRecord[]> {
    const { rows } = await db.query<SeatRecord>(
      `SELECT * FROM seats
       WHERE event_id = $1 AND id = ANY($2::uuid[])
       ORDER BY id ASC`,
      [eventId, seatIds]
    );
    return rows;
  }

  /**
   * Acquires row-level exclusive locks on seats in deterministic ascending UUID order.
   * Ordering prevents deadlocks when concurrent users request overlapping sets like
   * [seatA, seatB] vs [seatB, seatA].
   */
  async lockSeatsForUpdate(
    eventId: string,
    seatIds: string[],
    db: DbClient
  ): Promise<SeatRecord[]> {
    const { rows } = await db.query<SeatRecord>(
      `SELECT * FROM seats
       WHERE event_id = $1 AND id = ANY($2::uuid[])
       ORDER BY id ASC
       FOR UPDATE`,
      [eventId, seatIds]
    );
    return rows;
  }

  async updateStatus(seatIds: string[], status: SeatStatus, db: DbClient): Promise<void> {
    if (seatIds.length === 0) return;
    await db.query(
      `UPDATE seats
       SET status = $2, updated_at = NOW()
       WHERE id = ANY($1::uuid[])`,
      [seatIds, status]
    );
  }
}

export const seatRepository = new SeatRepository();
