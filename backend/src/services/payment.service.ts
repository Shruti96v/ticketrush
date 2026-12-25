import { withTransaction } from '../config/db';
import { logger } from '../config/logger';
import { bookingRepository, BookingRepository } from '../repositories/booking.repository';
import { paymentRepository, PaymentRepository } from '../repositories/payment.repository';
import { seatRepository, SeatRepository } from '../repositories/seat.repository';
import {
  webhookEventRepository,
  WebhookEventRepository,
} from '../repositories/webhookEvent.repository';
import { bookingService, BookingService } from './booking.service';
import { razorpayService, RazorpayService } from './razorpay.service';
import { sha256Hex } from '../utils/crypto';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../utils/errors';

export interface RazorpayWebhookPayload {
  entity?: string;
  account_id?: string;
  event: string;
  payload?: {
    payment?: {
      entity?: {
        id: string;
        order_id: string;
        amount: number;
        currency: string;
        status: string;
        error_description?: string;
      };
    };
  };
}

export class PaymentService {
  constructor(
    private readonly bookings: BookingRepository = bookingRepository,
    private readonly payments: PaymentRepository = paymentRepository,
    private readonly seats: SeatRepository = seatRepository,
    private readonly webhooks: WebhookEventRepository = webhookEventRepository,
    private readonly bookingSvc: BookingService = bookingService,
    private readonly razorpay: RazorpayService = razorpayService
  ) {}

  async createOrder(bookingId: string, userId: string, isAdmin = false) {
    const booking = await this.bookings.findById(bookingId);
    if (!booking) {
      throw new NotFoundError('Booking not found');
    }
    if (!isAdmin && booking.user_id !== userId) {
      throw new ForbiddenError('You do not have access to this booking');
    }
    if (booking.status !== 'PENDING') {
      throw new ConflictError(
        `Cannot create payment order for booking in ${booking.status} state.`,
        'INVALID_BOOKING_STATUS'
      );
    }
    if (booking.expires_at.getTime() <= Date.now()) {
      await this.bookingSvc.expireBookingIfUnpaid(booking.id);
      throw new ConflictError('Booking hold has expired. Please select seats again.', 'HOLD_EXPIRED');
    }

    // Reuse existing Razorpay order if checkout is retried for the same pending booking.
    if (booking.razorpay_order_id) {
      return {
        bookingId: booking.id,
        bookingCode: booking.booking_code,
        orderId: booking.razorpay_order_id,
        amountCents: booking.total_amount_cents,
        currency: booking.currency,
        keyId: this.razorpay.getPublicKeyId(),
        mockMode: this.razorpay.isMockMode(),
        expiresAt: booking.expires_at,
      };
    }

    const order = await this.razorpay.createOrder({
      amountCents: booking.total_amount_cents,
      currency: booking.currency,
      receipt: booking.booking_code,
      notes: {
        bookingId: booking.id,
        eventId: booking.event_id,
        userId: booking.user_id,
      },
    });

    await withTransaction(async (client) => {
      const locked = await this.bookings.findByIdForUpdate(booking.id, client);
      if (!locked || locked.status !== 'PENDING') {
        throw new ConflictError('Booking is no longer pending.', 'INVALID_BOOKING_STATUS');
      }
      await this.bookings.setRazorpayOrderId(booking.id, order.id, client);
      await this.payments.createOrderRecord(
        {
          bookingId: booking.id,
          razorpayOrderId: order.id,
          amountCents: booking.total_amount_cents,
          currency: booking.currency,
          rawPayload: order as unknown as Record<string, unknown>,
        },
        client
      );
    });

    return {
      bookingId: booking.id,
      bookingCode: booking.booking_code,
      orderId: order.id,
      amountCents: order.amount,
      currency: order.currency,
      keyId: order.keyId,
      mockMode: order.mock,
      expiresAt: booking.expires_at,
    };
  }

  /**
   * Verifies Razorpay checkout signature and confirms booking atomically.
   * Safe to call even if the webhook arrives concurrently (both lock the booking row FOR UPDATE).
   */
  async verifyPayment(input: {
    userId: string;
    isAdmin?: boolean;
    bookingId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
  }) {
    const isValid = this.razorpay.verifyPaymentSignature(
      input.razorpayOrderId,
      input.razorpayPaymentId,
      input.razorpaySignature
    );
    if (!isValid) {
      throw new BadRequestError('Invalid Razorpay payment signature');
    }

    const result = await withTransaction(async (client) => {
      const booking = await this.bookings.findByIdForUpdate(input.bookingId, client);
      if (!booking) {
        throw new NotFoundError('Booking not found');
      }
      if (!input.isAdmin && booking.user_id !== input.userId) {
        throw new ForbiddenError('You do not have access to this booking');
      }
      if (booking.razorpay_order_id !== input.razorpayOrderId) {
        throw new BadRequestError('Order ID does not match this booking');
      }

      if (booking.status === 'CONFIRMED') {
        return { booking, seatIds: [] as string[], newlyConfirmed: false, refundRequired: false };
      }

      if (booking.status === 'EXPIRED' || booking.status === 'CANCELLED') {
        await this.payments.markCapturedByOrderId(
          {
            razorpayOrderId: input.razorpayOrderId,
            razorpayPaymentId: input.razorpayPaymentId,
            razorpaySignature: input.razorpaySignature,
            status: 'REFUND_REQUIRED',
            failureReason: `Payment arrived after booking became ${booking.status}`,
          },
          client
        );
        return { booking, seatIds: [] as string[], newlyConfirmed: false, refundRequired: true };
      }

      const seatIds = await this.bookings.getSeatIdsForBooking(booking.id, client);
      const confirmed = await this.bookings.markConfirmed(booking.id, client);
      await this.seats.updateStatus(seatIds, 'BOOKED', client);
      await this.payments.markCapturedByOrderId(
        {
          razorpayOrderId: input.razorpayOrderId,
          razorpayPaymentId: input.razorpayPaymentId,
          razorpaySignature: input.razorpaySignature,
          status: 'CAPTURED',
        },
        client
      );

      return { booking: confirmed, seatIds, newlyConfirmed: true, refundRequired: false };
    });

    if (result.refundRequired) {
      throw new ConflictError(
        'Your booking expired before payment finished. Payment has been flagged for automatic refund.',
        'PAYMENT_AFTER_EXPIRY'
      );
    }

    if (result.newlyConfirmed) {
      await this.bookingSvc.finalizeAfterConfirmation(result.booking.id, result.seatIds);
    }

    const detailed = await this.bookings.findDetailedById(result.booking.id);
    return {
      booking: detailed ?? result.booking,
      alreadyConfirmed: !result.newlyConfirmed,
    };
  }

  /**
   * Handles Razorpay webhook deliveries idempotently using:
   *  1) HMAC SHA-256 signature verification over raw request bytes.
   *  2) Unique constraint on webhook_events (provider, event_id) via INSERT ... ON CONFLICT DO NOTHING.
   *  3) Row-level booking lock (SELECT ... FOR UPDATE) guarding state transitions.
   */
  async handleWebhook(params: {
    rawBody: Buffer;
    signatureHeader?: string;
    eventIdHeader?: string;
    payload: RazorpayWebhookPayload;
  }) {
    if (!params.signatureHeader) {
      throw new UnauthorizedError('Missing X-Razorpay-Signature header');
    }
    if (!this.razorpay.verifyWebhookSignature(params.rawBody, params.signatureHeader)) {
      throw new UnauthorizedError('Invalid webhook signature');
    }

    const paymentEntity = params.payload.payload?.payment?.entity;
    const derivedEventId =
      params.eventIdHeader?.trim() ||
      (paymentEntity?.id
        ? `${params.payload.event}:${paymentEntity.id}`
        : `hash:${sha256Hex(params.rawBody)}`);

    const outcome = await withTransaction(async (client) => {
      const claimed = await this.webhooks.claimEvent(
        {
          provider: 'razorpay',
          eventId: derivedEventId,
          eventType: params.payload.event,
          payload: params.payload as unknown as Record<string, unknown>,
        },
        client
      );

      if (!claimed) {
        return { duplicate: true, bookingId: null as string | null, seatIds: [] as string[], newlyConfirmed: false };
      }

      if (
        (params.payload.event === 'payment.captured' || params.payload.event === 'order.paid') &&
        paymentEntity?.order_id
      ) {
        const booking = await this.bookings.findByOrderIdForUpdate(paymentEntity.order_id, client);
        if (!booking) {
          await this.webhooks.markProcessed(
            'razorpay',
            derivedEventId,
            'IGNORED',
            client,
            `No booking found for order ${paymentEntity.order_id}`
          );
          return { duplicate: false, bookingId: null, seatIds: [] as string[], newlyConfirmed: false };
        }

        if (booking.status === 'CONFIRMED') {
          await this.webhooks.markProcessed('razorpay', derivedEventId, 'PROCESSED', client);
          return { duplicate: false, bookingId: booking.id, seatIds: [] as string[], newlyConfirmed: false };
        }

        if (booking.status === 'EXPIRED' || booking.status === 'CANCELLED') {
          await this.payments.markCapturedByOrderId(
            {
              razorpayOrderId: paymentEntity.order_id,
              razorpayPaymentId: paymentEntity.id,
              status: 'REFUND_REQUIRED',
              failureReason: `Webhook ${params.payload.event} arrived after booking became ${booking.status}`,
              rawPayload: params.payload as unknown as Record<string, unknown>,
            },
            client
          );
          await this.webhooks.markProcessed(
            'razorpay',
            derivedEventId,
            'PROCESSED',
            client,
            'Flagged payment for refund due to expired booking'
          );
          return { duplicate: false, bookingId: booking.id, seatIds: [] as string[], newlyConfirmed: false };
        }

        const seatIds = await this.bookings.getSeatIdsForBooking(booking.id, client);
        await this.bookings.markConfirmed(booking.id, client);
        await this.seats.updateStatus(seatIds, 'BOOKED', client);
        await this.payments.markCapturedByOrderId(
          {
            razorpayOrderId: paymentEntity.order_id,
            razorpayPaymentId: paymentEntity.id,
            status: 'CAPTURED',
            rawPayload: params.payload as unknown as Record<string, unknown>,
          },
          client
        );
        await this.webhooks.markProcessed('razorpay', derivedEventId, 'PROCESSED', client);

        return { duplicate: false, bookingId: booking.id, seatIds, newlyConfirmed: true };
      }

      if (params.payload.event === 'payment.failed' && paymentEntity?.order_id) {
        await this.payments.markFailedByOrderId(
          paymentEntity.order_id,
          paymentEntity.id ?? null,
          paymentEntity.error_description ?? 'Payment failed',
          params.payload as unknown as Record<string, unknown>,
          client
        );
        await this.webhooks.markProcessed('razorpay', derivedEventId, 'PROCESSED', client);
        return { duplicate: false, bookingId: null, seatIds: [] as string[], newlyConfirmed: false };
      }

      await this.webhooks.markProcessed('razorpay', derivedEventId, 'IGNORED', client);
      return { duplicate: false, bookingId: null, seatIds: [] as string[], newlyConfirmed: false };
    });

    if (outcome.newlyConfirmed && outcome.bookingId) {
      await this.bookingSvc.finalizeAfterConfirmation(outcome.bookingId, outcome.seatIds);
      logger.info({ bookingId: outcome.bookingId, eventId: derivedEventId }, 'Webhook confirmed booking');
    }

    return {
      eventId: derivedEventId,
      duplicate: outcome.duplicate,
      confirmed: outcome.newlyConfirmed,
    };
  }
}

export const paymentService = new PaymentService();
