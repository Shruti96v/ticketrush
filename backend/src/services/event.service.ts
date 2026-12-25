import { withTransaction } from '../config/db';
import {
  eventRepository,
  EventRepository,
  EventStatus,
  ListEventsFilter,
} from '../repositories/event.repository';
import {
  seatRepository,
  SeatRecord,
  SeatRepository,
  SeatSectionRecord,
} from '../repositories/seat.repository';
import { cacheService, CacheService } from './cache.service';
import { holdService, HoldService } from './hold.service';
import { hashObject, RedisKeys } from '../utils/redisKeys';
import { NotFoundError } from '../utils/errors';

export interface CreateEventSectionInput {
  name: string;
  priceCents: number;
  rowsCount: number;
  seatsPerRow: number;
}

export interface CreateEventWithSeatsInput {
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
  sections: CreateEventSectionInput[];
}

interface CachedSeatMap {
  eventId: string;
  sections: SeatSectionRecord[];
  seats: SeatRecord[];
  cachedAt: string;
}

export class EventService {
  constructor(
    private readonly events: EventRepository = eventRepository,
    private readonly seats: SeatRepository = seatRepository,
    private readonly cache: CacheService = cacheService,
    private readonly holds: HoldService = holdService
  ) {}

  async createEvent(input: CreateEventWithSeatsInput) {
    const result = await withTransaction(async (client) => {
      const event = await this.events.create(
        {
          title: input.title,
          description: input.description,
          venue: input.venue,
          city: input.city,
          category: input.category,
          imageUrl: input.imageUrl,
          startsAt: input.startsAt,
          doorsOpenAt: input.doorsOpenAt,
          status: input.status ?? 'PUBLISHED',
          createdBy: input.createdBy,
        },
        client
      );

      const sections: SeatSectionRecord[] = [];
      let totalSeatsCreated = 0;

      for (let i = 0; i < input.sections.length; i++) {
        const secInput = input.sections[i];
        const section = await this.seats.createSection(
          {
            eventId: event.id,
            name: secInput.name,
            priceCents: secInput.priceCents,
            rowsCount: secInput.rowsCount,
            seatsPerRow: secInput.seatsPerRow,
            sortOrder: i,
          },
          client
        );
        const createdSeats = await this.seats.createSeatsForSection(section, client);
        sections.push(section);
        totalSeatsCreated += createdSeats.length;
      }

      return { event, sections, totalSeatsCreated };
    });

    await this.cache.invalidateEventLists();
    await this.cache.invalidateAdminDashboard();

    return result;
  }

  async listEvents(filter: ListEventsFilter) {
    const cacheKey = RedisKeys.eventsListCache(hashObject(filter as Record<string, unknown>));
    const cached = await this.cache.getJson<unknown[]>(cacheKey);
    if (cached) {
      return { events: cached, cacheHit: true };
    }

    const events = await this.events.list(filter);
    await this.cache.setEventListCache(cacheKey, events, 60);
    return { events, cacheHit: false };
  }

  async getEventById(eventId: string) {
    const cacheKey = RedisKeys.eventDetailCache(eventId);
    const cached = await this.cache.getJson<Record<string, unknown>>(cacheKey);
    if (cached) {
      return cached;
    }

    const event = await this.events.findById(eventId);
    if (!event) {
      throw new NotFoundError('Event not found');
    }

    const sections = await this.seats.findSectionsByEvent(eventId);
    const payload = { ...event, sections };
    await this.cache.setJson(cacheKey, payload, 60);
    return payload;
  }

  /**
   * Returns the event seat map by combining:
   *  1) Redis-cached Postgres seat topology & committed statuses (30s TTL)
   *  2) Live Redis seat-hold overlay via a single MGET call
   * This gives sub-millisecond reads with zero stale-hold races.
   */
  async getSeatAvailability(eventId: string, viewerUserId?: string) {
    const event = await this.getEventById(eventId);
    const cacheKey = RedisKeys.eventSeatsCache(eventId);

    let baseMap = await this.cache.getJson<CachedSeatMap>(cacheKey);
    let cacheHit = true;

    if (!baseMap) {
      cacheHit = false;
      const [sections, seats] = await Promise.all([
        this.seats.findSectionsByEvent(eventId),
        this.seats.findSeatsByEvent(eventId),
      ]);
      baseMap = {
        eventId,
        sections,
        seats,
        cachedAt: new Date().toISOString(),
      };
      await this.cache.setJson(cacheKey, baseMap, 30);
    }

    const availableSeatIds = baseMap.seats
      .filter((s) => s.status === 'AVAILABLE')
      .map((s) => s.id);
    const holdMap = await this.holds.getHoldMap(eventId, availableSeatIds);

    let availableCount = 0;
    let heldCount = 0;
    let reservedCount = 0;
    let bookedCount = 0;

    const seatsWithState = baseMap.seats.map((seat) => {
      const activeHold = seat.status === 'AVAILABLE' ? holdMap.get(seat.id) : undefined;
      let displayStatus: 'AVAILABLE' | 'HELD' | 'RESERVED' | 'BOOKED' = seat.status;
      let heldByMe = false;

      if (activeHold) {
        displayStatus = 'HELD';
        heldByMe = Boolean(viewerUserId && activeHold.userId === viewerUserId);
        heldCount++;
      } else if (seat.status === 'AVAILABLE') {
        availableCount++;
      } else if (seat.status === 'RESERVED') {
        reservedCount++;
      } else if (seat.status === 'BOOKED') {
        bookedCount++;
      }

      return {
        id: seat.id,
        sectionId: seat.section_id,
        rowLabel: seat.row_label,
        seatNumber: seat.seat_number,
        label: seat.label,
        priceCents: seat.price_cents,
        status: seat.status,
        displayStatus,
        heldByMe,
        ...(heldByMe && activeHold ? { holdId: activeHold.holdId } : {}),
      };
    });

    return {
      eventId,
      eventTitle: (event as { title?: string }).title,
      cacheHit,
      summary: {
        total: seatsWithState.length,
        available: availableCount,
        held: heldCount,
        reserved: reservedCount,
        booked: bookedCount,
      },
      sections: baseMap.sections.map((sec) => ({
        id: sec.id,
        name: sec.name,
        priceCents: sec.price_cents,
        rowsCount: sec.rows_count,
        seatsPerRow: sec.seats_per_row,
        sortOrder: sec.sort_order,
      })),
      seats: seatsWithState,
    };
  }

  async updateEventStatus(eventId: string, status: EventStatus) {
    const updated = await this.events.updateStatus(eventId, status);
    if (!updated) {
      throw new NotFoundError('Event not found');
    }
    await this.cache.invalidateEvent(eventId);
    return updated;
  }
}

export const eventService = new EventService();
