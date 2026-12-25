import { Queue } from 'bullmq';
import { createBullRedisConnection } from '../config/redis';
import { env } from '../config/env';
import { logger } from '../config/logger';

export const BOOKING_EXPIRY_QUEUE = 'booking-expiry';
export const NOTIFICATION_QUEUE = 'notifications';

export interface ExpireBookingJobData {
  bookingId: string;
}

export interface SweepExpiredJobData {
  triggeredAt: string;
}

export interface BookingConfirmationEmailJobData {
  bookingId: string;
  userId: string;
  recipientEmail: string;
  recipientName: string;
  bookingCode: string;
  eventTitle: string;
  venue: string;
  startsAt: string;
  seatLabels: string[];
  totalAmountCents: number;
  currency: string;
}

const expiryConnection = createBullRedisConnection();
const notificationConnection = createBullRedisConnection();

export const bookingExpiryQueue = new Queue<ExpireBookingJobData | SweepExpiredJobData>(
  BOOKING_EXPIRY_QUEUE,
  {
    connection: expiryConnection,
    defaultJobOptions: {
      removeOnComplete: 500,
      removeOnFail: 1000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  }
);

export const notificationQueue = new Queue<BookingConfirmationEmailJobData>(NOTIFICATION_QUEUE, {
  connection: notificationConnection,
  defaultJobOptions: {
    removeOnComplete: 500,
    removeOnFail: 1000,
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
  },
});

export function expiryJobId(bookingId: string): string {
  return `expiry-${bookingId}`;
}

export function confirmationEmailJobId(bookingId: string): string {
  return `email-confirm-${bookingId}`;
}

export async function scheduleBookingExpiry(bookingId: string, expiresAt: Date): Promise<void> {
  const delayMs = Math.max(expiresAt.getTime() - Date.now(), 1000);
  try {
    await bookingExpiryQueue.add(
      'expire-booking',
      { bookingId },
      {
        jobId: expiryJobId(bookingId),
        delay: delayMs,
      }
    );
  } catch (err) {
    logger.warn({ err, bookingId }, 'Failed to enqueue delayed expiry job; sweeper will cover it');
  }
}

export async function cancelBookingExpiryJob(bookingId: string): Promise<void> {
  try {
    const job = await bookingExpiryQueue.getJob(expiryJobId(bookingId));
    if (job) {
      await job.remove();
    }
  } catch (err) {
    logger.debug({ err, bookingId }, 'Could not remove expiry job (may already be running/completed)');
  }
}

export async function enqueueConfirmationEmail(
  data: BookingConfirmationEmailJobData
): Promise<void> {
  try {
    await notificationQueue.add('booking-confirmation', data, {
      // Deterministic jobId ensures duplicate webhooks or retries never send two emails.
      jobId: confirmationEmailJobId(data.bookingId),
    });
  } catch (err) {
    logger.warn({ err, bookingId: data.bookingId }, 'Failed to enqueue confirmation email');
  }
}

export async function ensureExpirySweeper(): Promise<void> {
  await bookingExpiryQueue.add(
    'sweep-expired',
    { triggeredAt: new Date().toISOString() },
    {
      repeat: { every: env.EXPIRY_SWEEP_INTERVAL_MS },
      jobId: 'repeat-expiry-sweeper',
    }
  );
}

export async function closeQueues(): Promise<void> {
  await Promise.all([
    bookingExpiryQueue.close().catch(() => undefined),
    notificationQueue.close().catch(() => undefined),
  ]);
  await Promise.all([
    expiryConnection.quit().catch(() => expiryConnection.disconnect()),
    notificationConnection.quit().catch(() => notificationConnection.disconnect()),
  ]);
}
