import { PaymentService } from '../../src/services/payment.service';
import { RazorpayService } from '../../src/services/razorpay.service';
import { withTransaction } from '../../src/config/db';
import { hmacSha256Hex } from '../../src/utils/crypto';
import { env } from '../../src/config/env';

jest.mock('../../src/config/redis', () => ({
  redis: { eval: jest.fn(), get: jest.fn(), set: jest.fn(), mget: jest.fn(), del: jest.fn() },
  createBullRedisConnection: jest.fn(),
  closeRedis: jest.fn(),
}));

jest.mock('../../src/queues', () => ({
  scheduleBookingExpiry: jest.fn().mockResolvedValue(undefined),
  cancelBookingExpiryJob: jest.fn().mockResolvedValue(undefined),
  enqueueConfirmationEmail: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../src/config/db', () => ({
  withTransaction: jest.fn(),
  pool: { query: jest.fn() },
}));

const mockedWithTransaction = withTransaction as jest.MockedFunction<typeof withTransaction>;

describe('PaymentService (unit)', () => {
  const mockBookings = {
    findById: jest.fn(),
    findByIdForUpdate: jest.fn(),
    findByOrderIdForUpdate: jest.fn(),
    getSeatIdsForBooking: jest.fn(),
    markConfirmed: jest.fn(),
    findDetailedById: jest.fn(),
  };
  const mockPayments = {
    createOrderRecord: jest.fn(),
    markCapturedByOrderId: jest.fn(),
    markFailedByOrderId: jest.fn(),
  };
  const mockSeats = {
    updateStatus: jest.fn(),
  };
  const mockWebhooks = {
    claimEvent: jest.fn(),
    markProcessed: jest.fn(),
  };
  const mockBookingSvc = {
    finalizeAfterConfirmation: jest.fn().mockResolvedValue(undefined),
    expireBookingIfUnpaid: jest.fn(),
  };

  let service: PaymentService;
  let razorpay: RazorpayService;

  beforeEach(() => {
    jest.clearAllMocks();
    razorpay = new RazorpayService();
    service = new PaymentService(
      mockBookings as never,
      mockPayments as never,
      mockSeats as never,
      mockWebhooks as never,
      mockBookingSvc as never,
      razorpay
    );
    mockedWithTransaction.mockImplementation(async (fn) => fn({ query: jest.fn() } as never));
  });

  it('rejects verifyPayment when HMAC signature is invalid', async () => {
    await expect(
      service.verifyPayment({
        userId: 'u-1',
        bookingId: 'b-1',
        razorpayOrderId: 'order_123',
        razorpayPaymentId: 'pay_123',
        razorpaySignature: 'bad-signature',
      })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('treats duplicate webhook delivery idempotently without re-confirming', async () => {
    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_123',
            order_id: 'order_123',
            amount: 100000,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = hmacSha256Hex(rawBody, env.RAZORPAY_WEBHOOK_SECRET);

    mockWebhooks.claimEvent
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    mockBookings.findByOrderIdForUpdate.mockResolvedValue({
      id: 'b-1',
      status: 'PENDING',
    });
    mockBookings.getSeatIdsForBooking.mockResolvedValue(['s-1']);

    const first = await service.handleWebhook({
      rawBody,
      signatureHeader: signature,
      eventIdHeader: 'evt_abc',
      payload,
    });
    const second = await service.handleWebhook({
      rawBody,
      signatureHeader: signature,
      eventIdHeader: 'evt_abc',
      payload,
    });

    expect(first).toEqual({ eventId: 'evt_abc', duplicate: false, confirmed: true });
    expect(second).toEqual({ eventId: 'evt_abc', duplicate: true, confirmed: false });
    expect(mockBookings.markConfirmed).toHaveBeenCalledTimes(1);
    expect(mockBookingSvc.finalizeAfterConfirmation).toHaveBeenCalledTimes(1);
  });

  it('flags payment REFUND_REQUIRED when webhook arrives after booking expired', async () => {
    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_late',
            order_id: 'order_late',
            amount: 100000,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payload));
    const signature = hmacSha256Hex(rawBody, env.RAZORPAY_WEBHOOK_SECRET);

    mockWebhooks.claimEvent.mockResolvedValue(true);
    mockBookings.findByOrderIdForUpdate.mockResolvedValue({
      id: 'b-exp',
      status: 'EXPIRED',
    });

    const result = await service.handleWebhook({
      rawBody,
      signatureHeader: signature,
      eventIdHeader: 'evt_late',
      payload,
    });

    expect(result.confirmed).toBe(false);
    expect(mockPayments.markCapturedByOrderId).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'REFUND_REQUIRED' }),
      expect.anything()
    );
    expect(mockBookings.markConfirmed).not.toHaveBeenCalled();
  });
});
