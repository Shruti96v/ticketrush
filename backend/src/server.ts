import { createApp } from './app';
import { env } from './config/env';
import { logger } from './config/logger';
import { closePool } from './config/db';
import { closeRedis } from './config/redis';
import { closeQueues } from './queues';

const app = createApp();
const server = app.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, env: env.NODE_ENV, razorpayMock: env.RAZORPAY_MOCK_MODE },
    'TicketRush API server listening'
  );
});

async function shutdown(signal: string) {
  logger.info({ signal }, 'Shutting down TicketRush API gracefully');
  server.close(async () => {
    await Promise.all([closeQueues(), closeRedis(), closePool()]);
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
