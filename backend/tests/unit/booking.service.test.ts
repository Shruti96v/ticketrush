import { BookingService } from '../../src/services/booking.service';
import { withTransaction } from '../../src/config/db';
import {
  cancelBookingExpiryJob,
  enqueueConfirmationEmail,
  scheduleBookingExpiry,
} from '../../src/queues';

jest.mock('../../src/config/redis', () => ({
  redis: { eval: jest.fn(), get: jest.fn(), set: jest.fn(), mget: jest.fn(), del: jest.fn() },
  createBullRedisConnection: jest.fn(),
  closeRedis: jest.fn(),
}));

jest.mock('../../src/config/db', () => ({
  withTransaction: jest.fn(),
  pool: { query: jest.fn() },
  closePool: jest.fn(),
}));

jest.mock('../../src/queues', () => ({
  scheduleBookingExpiry: jest.fn().mockResolvedValue(undefined),
  cancelBookingExpiryJob: jest.fn().mockResolvedValue(undefined),
  enqueueConfirmationEmail: jest.fn().mockResolvedValue(undefined),
}));

const mockedWithTransaction = withTransaction as jest.MockedFunction<typeof withTransaction>;

describe('BookingService (unit)', () => {
  const mockBookings = {
    findByIdempotencyKey: jest.fn(),
    create: jest.fn(),
    attachSeats: jest.fn(),
    findDetailedById: jest.fn(),
    findByIdForUpdate: jest.fn(),
    getSeatIdsForBooking: jest.fn(),
    markReleased: jest.fn(),
    deactivateBookingSeats: jest.fn(),
    findExpiredPendingIds: jest.fn(),
  };

  const mockSeats = {
    lockSeatsForUpdate: jest.fn(),
    updateStatus: jest.fn(),
  };

  const mockEvents = {
    findById: jest.fn(),
  };

  const mockHolds = {
    validateHoldOwnership: jest.fn(),
    assertNoForeignHolds: jest.fn(),
    clearSeatHoldsForce: jest.fn().mockResolvedValue(undefined),
  };

  const mockCache = {
    invalidateSeatMap: jest.fn().mockResolvedValue(undefined),
  };

  let service: BookingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new BookingService(
      mockBookings as never,
      mockSeats as never,
      mockEvents as never,
      mockHolds as never,
      mockCache as never
    );
    mockedWithTransaction.mockImplementation(async (fn) => fn({ query: jest.fn() } as never));
  });

  it('returns existing booking on idempotent retry without creating a second booking', async () => {
    const existing = { id: 'b-1', status: 'PENDING' };
    mockBookings.findByIdempotencyKey.mockResolvedValue(existing);
    mockBookings.findDetailedById.mockResolvedValue({ ...existing, seats: [] });

    const res = await service.createBooking({
      userId: 'u-1',
      eventId: 'e-1',
      seatIds: ['s-1'],
      idempotencyKey: 'idem-123',
    });

    expect(res.idempotentReplay).toBe(true);
    expect(mockBookings.create).not.toHaveBeenCalled();
    expect(scheduleBookingExpiry).not.toHaveBeenCalled();
  });

  it('locks seats, creates booking, marks RESERVED, and schedules expiry job', async () => {
    const expiresAt = new Date(Date.now() + 300_000);
    mockBookings.findByIdempotencyKey.mockResolvedValue(null);
    mockEvents.findById.mockResolvedValue({ id: 'e-1', status: 'PUBLISHED' });
    mockHolds.validateHoldOwnership.mockResolvedValue({
      holdId: 'h-1',
      userId: 'u-1',
      eventId: 'e-1',
      seatIds: ['s-1', 's-2'],
      expiresAt: expiresAt.toISOString(),
      ttlSeconds: 300,
    });
    mockSeats.lockSeatsForUpdate.mockResolvedValue([
      { id: 's-1', status: 'AVAILABLE', price_cents: 100000 },
      { id: 's-2', status: 'AVAILABLE', price_cents: 150000 },
    ]);
    mockBookings.create.mockResolvedValue({
      id: 'b-1',
      booking_code: 'TR-ABCD1234',
      event_id: 'e-1',
      expires_at: expiresAt,
      total_amount_cents: 250000,
    });
    mockBookings.findDetailedById.mockResolvedValue({ id: 'b-1', total_amount_cents: 250000 });

    const result = await service.createBooking({
      userId: 'u-1',
      eventId: 'e-1',
      holdId: 'h-1',
    });

    expect(result.idempotentReplay).toBe(false);
    expect(mockSeats.lockSeatsForUpdate).toHaveBeenCalledWith('e-1', ['s-1', 's-2'], expect.anything());
    expect(mockBookings.create).toHaveBeenCalledWith(
      expect.objectContaining({ totalAmountCents: 250000 }),
      expect.anything()
    );
    expect(mockBookings.attachSeats).toHaveBeenCalledTimes(1);
    expect(mockSeats.updateStatus).toHaveBeenCalledWith(['s-1', 's-2'], 'RESERVED', expect.anything());
    expect(scheduleBookingExpiry).toHaveBeenCalledWith('b-1', expiresAt);
    expect(mockCache.invalidateSeatMap).toHaveBeenCalledWith('e-1');
  });

  it('rejects booking with 409 Conflict if any locked seat is no longer AVAILABLE', async () => {
    mockBookings.findByIdempotencyKey.mockResolvedValue(null);
    mockEvents.findById.mockResolvedValue({ id: 'e-1', status: 'PUBLISHED' });
    mockHolds.assertNoForeignHolds.mockResolvedValue(undefined);
    mockSeats.lockSeatsForUpdate.mockResolvedValue([
      { id: 's-1', status: 'BOOKED', price_cents: 100000 },
    ]);

    await expect(
      service.createBooking({ userId: 'u-1', eventId: 'e-1', seatIds: ['s-1'] })
    ).rejects.toMatchObject({ statusCode: 409, code: 'SEAT_ALREADY_BOOKED' });

    expect(mockBookings.create).not.toHaveBeenCalled();
    expect(scheduleBookingExpiry).not.toHaveBeenCalled();
  });

  it('expires an overdue PENDING booking and releases seats back to AVAILABLE', async () => {
    mockBookings.findByIdForUpdate.mockResolvedValue({
      id: 'b-expired',
      event_id: 'e-1',
      hold_id: 'h-1',
      status: 'PENDING',
      expires_at: new Date(Date.now() - 5000),
    });
    mockBookings.getSeatIdsForBooking.mockResolvedValue(['s-1', 's-2']);
    mockBookings.markReleased.mockResolvedValue({
      id: 'b-expired',
      event_id: 'e-1',
      hold_id: 'h-1',
      status: 'EXPIRED',
    });

    const expired = await service.expireBookingIfUnpaid('b-expired');

    expect(expired).toBe(true);
    expect(mockBookings.deactivateBookingSeats).toHaveBeenCalledWith('b-expired', expect.anything());
    expect(mockSeats.updateStatus).toHaveBeenCalledWith(['s-1', 's-2'], 'AVAILABLE', expect.anything());
    expect(mockHolds.clearSeatHoldsForce).toHaveBeenCalledWith('e-1', ['s-1', 's-2'], 'h-1');
    expect(mockCache.invalidateSeatMap).toHaveBeenCalledWith('e-1');
  });

  it('does NOT expire a booking that is already CONFIRMED', async () => {
    mockBookings.findByIdForUpdate.mockResolvedValue({
      id: 'b-ok',
      status: 'CONFIRMED',
      expires_at: new Date(Date.now() - 5000),
    });

    const expired = await service.expireBookingIfUnpaid('b-ok');

    expect(expired).toBe(false);
    expect(mockBookings.markReleased).not.toHaveBeenCalled();
  });

  it('cleans holds, cancels expiry job, and queues confirmation email after confirmation', async () => {
    mockBookings.findDetailedById.mockResolvedValue({
      id: 'b-1',
      user_id: 'u-1',
      event_id: 'e-1',
      hold_id: 'h-1',
      booking_code: 'TR-9999AAAA',
      user_email: 'fan@example.com',
      user_name: 'Fan',
      event_title: 'Concert',
      event_venue: 'Arena',
      event_city: 'Delhi',
      event_starts_at: new Date('2027-01-10T18:00:00Z'),
      seats: [{ label: 'VIP-A1' }, { label: 'VIP-A2' }],
      total_amount_cents: 500000,
      currency: 'INR',
    });

    await service.finalizeAfterConfirmation('b-1', ['s-1', 's-2']);

    expect(mockHolds.clearSeatHoldsForce).toHaveBeenCalledWith('e-1', ['s-1', 's-2'], 'h-1');
    expect(cancelBookingExpiryJob).toHaveBeenCalledWith('b-1');
    expect(enqueueConfirmationEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: 'b-1',
        recipientEmail: 'fan@example.com',
        seatLabels: ['VIP-A1', 'VIP-A2'],
      })
    );
  });
});
