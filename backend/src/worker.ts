import { Worker } from 'bullmq';
import { createBullRedisConnection, closeRedis } from './config/redis';
import { closePool } from './config/db';
import { logger } from './config/logger';
import {
  BOOKING_EXPIRY_QUEUE,
  BookingConfirmationEmailJobData,
  closeQueues,
  ensureExpirySweeper,
  ExpireBookingJobData,
  NOTIFICATION_QUEUE,
  SweepExpiredJobData,
} from './queues';
import { bookingService } from './services/booking.service';
import { notificationService } from './services/notification.service';

const expiryWorkerConn = createBullRedisConnection();
const notificationWorkerConn = createBullRedisConnection();

const expiryWorker = new Worker<ExpireBookingJobData | SweepExpiredJobData>(
  BOOKING_EXPIRY_QUEUE,
  async (job) => {
    if (job.name === 'sweep-expired') {
      const released = await bookingService.sweepExpiredBookings();
      if (released > 0) {
        logger.info({ released, jobId: job.id }, 'Sweeper released expired bookings');
      }
      return { released };
    }

    const data = job.data as ExpireBookingJobData;
    const expired = await bookingService.expireBookingIfUnpaid(data.bookingId);
    return { bookingId: data.bookingId, expired };
  },
  {
    connection: expiryWorkerConn,
    concurrency: 10,
  }
);

const notificationWorker = new Worker<BookingConfirmationEmailJobData>(
  NOTIFICATION_QUEUE,
  async (job) => {
    const messageId = await notificationService.sendBookingConfirmationEmail(job.data);
    return { messageId, bookingCode: job.data.bookingCode };
  },
  {
    connection: notificationWorkerConn,
    concurrency: 5,
  }
);

expiryWorker.on('failed', (job, err) => {
  logger.error({ jobId: job?.id, err }, 'Booking expiry job failed');
});

notificationWorker.on('failed', (job, err) => {
  logger.error({ jobId: job?.id, err }, 'Notification job failed');
});

async function bootstrap() {
  await ensureExpirySweeper();
  logger.info('TicketRush BullMQ worker started (expiry + notifications)');
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Worker bootstrap failed');
  process.exit(1);
});

async function shutdown(signal: string) {
  logger.info({ signal }, 'Shutting down BullMQ worker gracefully');
  await Promise.all([expiryWorker.close(), notificationWorker.close()]);
  await Promise.all([
    expiryWorkerConn.quit().catch(() => expiryWorkerConn.disconnect()),
    notificationWorkerConn.quit().catch(() => notificationWorkerConn.disconnect()),
    closeQueues(),
    closeRedis(),
    closePool(),
  ]);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
