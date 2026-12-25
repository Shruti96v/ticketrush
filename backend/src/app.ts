import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env';
import { pool } from './config/db';
import { redis } from './config/redis';
import { requestLogger } from './middlewares/requestLogger';
import { globalIpRateLimiter } from './middlewares/rateLimit';
import { errorHandler, notFoundHandler } from './middlewares/errorHandler';
import { asyncHandler } from './utils/asyncHandler';
import * as paymentController from './controllers/payment.controller';
import authRoutes from './routes/auth.routes';
import eventRoutes from './routes/event.routes';
import bookingRoutes from './routes/booking.routes';
import paymentRoutes from './routes/payment.routes';
import adminRoutes from './routes/admin.routes';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(',').map((o) => o.trim()),
      credentials: true,
    })
  );
  app.use(requestLogger);

  // Health & readiness probes bypass rate limiting.
  app.get('/health', async (_req, res) => {
    try {
      const [dbCheck, redisCheck] = await Promise.all([pool.query('SELECT 1'), redis.ping()]);
      res.status(200).json({
        success: true,
        status: 'ok',
        dependencies: {
          postgres: dbCheck.rowCount === 1 ? 'up' : 'down',
          redis: redisCheck === 'PONG' ? 'up' : 'down',
        },
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(503).json({
        success: false,
        status: 'degraded',
        error: err instanceof Error ? err.message : 'Dependency check failed',
      });
    }
  });

  // Mount Razorpay webhook BEFORE express.json() so HMAC verification runs on exact raw bytes.
  app.post(
    '/api/v1/payments/webhook',
    express.raw({ type: 'application/json', limit: '1mb' }),
    asyncHandler(paymentController.webhook)
  );

  app.use(express.json({ limit: '1mb' }));
  app.use('/api/v1', globalIpRateLimiter);

  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/events', eventRoutes);
  app.use('/api/v1/bookings', bookingRoutes);
  app.use('/api/v1/payments', paymentRoutes);
  app.use('/api/v1/admin', adminRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
