import { withTransaction } from '../config/db';
import { env } from '../config/env';
import { logger } from '../config/logger';
import {
  bookingRepository,
  BookingRepository,
  BookingRecord,
} from '../repositories/booking.repository';
import { seatRepository, SeatRepository } from '../repositories/seat.repository';
import { eventRepository, EventRepository } from '../repositories/event.repository';
import { holdService, HoldService } from './hold.service';
import { cacheService, CacheService } from './cache.service';
import {
  cancelBookingExpiryJob,
  enqueueConfirmationEmail,
  scheduleBookingExpiry,
} from '../queues';
import { generateBookingCode } from '../utils/crypto';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../utils/errors';

export interface CreateBookingCommand {
  userId: string;
  eventId: string;
  seatIds?: string[];
  holdId?: string;
  idempotencyKey?: string;
}

export class BookingService {
  constructor(
    private readonly bookings: BookingRepository = bookingRepository,
    private readonly seats: SeatRepository = seatRepository,
    private readonly events: EventRepository = eventRepository,
    private readonly holds: HoldService = holdService,
    private readonly cache: CacheService = cacheService
  ) {}

  /**
   * Creates a PENDING booking atomically using our two-tier concurrency defense:
   *  1) Verify Redis hold ownership (or ensure no foreign hold exists).
   *  2) Inside a PostgreSQL transaction, acquire row-level locks on all requested
   *     seats in deterministic ascending ID order (SELECT ... FOR UPDATE).
   *  3) Validate every seat is AVAILABLE, insert booking + booking_seats (protected
   *     by partial UNIQUE index on seat_id WHERE is_active = TRUE), and mark seats RESERVED.
   *  4) Schedule a BullMQ delayed job to expire unpaid bookings after TTL.
   */
  async createBooking(command: CreateBookingCommand) {
    // Idempotent retry support for flaky client networks.
    if (command.idempotencyKey) {
      const existing = await this.bookings.findByIdempotencyKey(
        command.userId,
        command.idempotencyKey
      );
      if (existing) {
        const detailed = await this.bookings.findDetailedById(existing.id);
        return { booking: detailed ?? existing, idempotentReplay: true };
      }
    }

    const event = await this.events.findById(command.eventId);
    if (!event) {
      throw new NotFoundError('Event not found');
    }
    if (event.status !== 'PUBLISHED') {
      throw new ConflictError('Event is not open for bookings', 'EVENT_NOT_AVAILABLE');
    }

    // Resolve seat IDs from either an active Redis hold or direct request body.
    let targetSeatIds: string[];
    let holdExpiresAt: Date;

    if (command.holdId) {
      const hold = await this.holds.validateHoldOwnership(
        command.holdId,
        command.userId,
        command.eventId,
        command.seatIds
      );
      targetSeatIds = hold.seatIds;
      holdExpiresAt = new Date(hold.expiresAt);
    } else if (command.seatIds && command.seatIds.length > 0) {
      targetSeatIds = Array.from(new Set(command.seatIds)).sort();
      if (targetSeatIds.length > env.MAX_SEATS_PER_BOOKING) {
        throw new BadRequestError(
          `You can book at most ${env.MAX_SEATS_PER_BOOKING} seats at once.`
        );
      }
      // Fast pre-check against Redis holds before opening a DB lock transaction.
      await this.holds.assertNoForeignHolds(command.eventId, command.userId, targetSeatIds);
      holdExpiresAt = new Date(Date.now() + env.SEAT_HOLD_TTL_SECONDS * 1000);
    } else {
      throw new BadRequestError('Provide either holdId or seatIds to create a booking.');
    }

    const createdBooking: BookingRecord = await withTransaction(async (client) => {
      // Lock requested seat rows in sorted UUID order to eliminate deadlocks.
      const lockedSeats = await this.seats.lockSeatsForUpdate(
        command.eventId,
        targetSeatIds,
        client
      );

      if (lockedSeats.length !== targetSeatIds.length) {
        throw new NotFoundError('One or more selected seats do not exist for this event.');
      }

      const unavailable = lockedSeats.filter((s) => s.status !== 'AVAILABLE');
      if (unavailable.length > 0) {
        throw new ConflictError(
          'One or more selected seats are already booked or reserved.',
          'SEAT_ALREADY_BOOKED',
          { seatIds: unavailable.map((s) => s.id) }
        );
      }

      const totalAmountCents = lockedSeats.reduce((sum, s) => sum + s.price_cents, 0);

      const booking = await this.bookings.create(
        {
          bookingCode: generateBookingCode(),
          userId: command.userId,
          eventId: command.eventId,
          totalAmountCents,
          currency: 'INR',
          holdId: command.holdId ?? null,
          idempotencyKey: command.idempotencyKey ?? null,
          expiresAt: holdExpiresAt,
        },
        client
      );

      // Even if a seat somehow slipped past the row lock, uq_booking_seats_active_seat
      // guarantees Postgres rejects the second insert with SQLSTATE 23505 (-> HTTP 409).
      await this.bookings.attachSeats(
        booking.id,
        command.eventId,
        lockedSeats.map((s) => ({ id: s.id, price_cents: s.price_cents })),
        client
      );

      await this.seats.updateStatus(targetSeatIds, 'RESERVED', client);

      return booking;
    });

    await Promise.all([
      scheduleBookingExpiry(createdBooking.id, createdBooking.expires_at),
      this.cache.invalidateSeatMap(command.eventId),
    ]);

    const detailed = await this.bookings.findDetailedById(createdBooking.id);
    return { booking: detailed ?? createdBooking, idempotentReplay: false };
  }

  async getBookingForUser(bookingId: string, userId: string, isAdmin = false) {
    const booking = await this.bookings.findDetailedById(bookingId);
    if (!booking) {
      throw new NotFoundError('Booking not found');
    }
    if (!isAdmin && booking.user_id !== userId) {
      throw new ForbiddenError('You do not have access to this booking');
    }
    return booking;
  }

  async listUserBookings(userId: string) {
    return this.bookings.listByUser(userId);
  }

  /**
   * Cancels a PENDING booking initiated by the owner or an admin,
   * releasing DB seats, Redis holds, and cached seat map.
   */
  async cancelBooking(bookingId: string, userId: string, isAdmin = false) {
    const released = await withTransaction(async (client) => {
      const booking = await this.bookings.findByIdForUpdate(bookingId, client);
      if (!booking) {
        throw new NotFoundError('Booking not found');
      }
      if (!isAdmin && booking.user_id !== userId) {
        throw new ForbiddenError('You do not have permission to cancel this booking');
      }
      if (booking.status === 'CONFIRMED') {
        throw new ConflictError('Confirmed bookings cannot be cancelled directly.', 'ALREADY_CONFIRMED');
      }
      if (booking.status === 'EXPIRED' || booking.status === 'CANCELLED') {
        return { booking, seatIds: [] as string[], changed: false };
      }

      const seatIds = await this.bookings.getSeatIdsForBooking(bookingId, client);
      const updated = await this.bookings.markReleased(
        bookingId,
        'CANCELLED',
        isAdmin ? 'Cancelled by admin' : 'Cancelled by user',
        client
      );
      await this.bookings.deactivateBookingSeats(bookingId, client);
      await this.seats.updateStatus(seatIds, 'AVAILABLE', client);

      return { booking: updated, seatIds, changed: true };
    });

    if (released.changed) {
      await Promise.all([
        this.holds.clearSeatHoldsForce(released.booking.event_id, released.seatIds, released.booking.hold_id),
        cancelBookingExpiryJob(bookingId),
        this.cache.invalidateSeatMap(released.booking.event_id),
      ]);
    }

    return released.booking;
  }

  /**
   * Idempotent expiry handler executed by BullMQ delayed jobs and the safety-net sweeper.
   * Only releases bookings that are still PENDING AND past their expires_at timestamp.
   */
  async expireBookingIfUnpaid(bookingId: string): Promise<boolean> {
    const result = await withTransaction(async (client) => {
      const booking = await this.bookings.findByIdForUpdate(bookingId, client);
      if (!booking || booking.status !== 'PENDING') {
        return { expired: false, booking: null, seatIds: [] as string[] };
      }
      if (booking.expires_at.getTime() > Date.now()) {
        return { expired: false, booking: null, seatIds: [] as string[] };
      }

      const seatIds = await this.bookings.getSeatIdsForBooking(bookingId, client);
      const updated = await this.bookings.markReleased(
        bookingId,
        'EXPIRED',
        'Hold expired before payment completion',
        client
      );
      await this.bookings.deactivateBookingSeats(bookingId, client);
      await this.seats.updateStatus(seatIds, 'AVAILABLE', client);

      return { expired: true, booking: updated, seatIds };
    });

    if (result.expired && result.booking) {
      await Promise.all([
        this.holds.clearSeatHoldsForce(
          result.booking.event_id,
          result.seatIds,
          result.booking.hold_id
        ),
        this.cache.invalidateSeatMap(result.booking.event_id),
      ]);
      logger.info({ bookingId, seatsReleased: result.seatIds.length }, 'Expired unpaid booking and released seats');
    }

    return result.expired;
  }

  async sweepExpiredBookings(): Promise<number> {
    const expiredIds = await this.bookings.findExpiredPendingIds(100);
    let releasedCount = 0;
    for (const id of expiredIds) {
      const didExpire = await this.expireBookingIfUnpaid(id);
      if (didExpire) releasedCount++;
    }
    return releasedCount;
  }

  /**
   * Dispatches confirmation email and post-confirm cache/hold cleanup.
   */
  async finalizeAfterConfirmation(bookingId: string, seatIds: string[]): Promise<void> {
    const detailed = await this.bookings.findDetailedById(bookingId);
    if (!detailed) return;

    await Promise.all([
      this.holds.clearSeatHoldsForce(detailed.event_id, seatIds, detailed.hold_id),
      cancelBookingExpiryJob(bookingId),
      this.cache.invalidateSeatMap(detailed.event_id),
    ]);

    if (detailed.user_email) {
      await enqueueConfirmationEmail({
        bookingId: detailed.id,
        userId: detailed.user_id,
        recipientEmail: detailed.user_email,
        recipientName: detailed.user_name ?? 'Guest',
        bookingCode: detailed.booking_code,
        eventTitle: detailed.event_title,
        venue: `${detailed.event_venue}, ${detailed.event_city}`,
        startsAt: new Date(detailed.event_starts_at).toISOString(),
        seatLabels: detailed.seats.map((s) => s.label),
        totalAmountCents: detailed.total_amount_cents,
        currency: detailed.currency,
      });
    }
  }
}

export const bookingService = new BookingService();
