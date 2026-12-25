import Redis, { RedisOptions } from 'ioredis';
import { env } from './env';
import { logger } from './logger';

function createRedisOptions(forBullMQ = false): RedisOptions {
  return {
    maxRetriesPerRequest: forBullMQ ? null : 3,
    enableReadyCheck: !forBullMQ,
    lazyConnect: false,
    retryStrategy: (times) => Math.min(times * 100, 2000),
  };
}

// General Redis client used for seat holds, caching, and rate limiting.
export const redis = new Redis(env.REDIS_URL, createRedisOptions(false));

redis.on('error', (err) => {
  logger.error({ err }, 'Redis client error');
});

// Separate connection factory for BullMQ because BullMQ blocks on BLPOP/BZPOPMIN
// and requires maxRetriesPerRequest: null.
export function createBullRedisConnection(): Redis {
  const client = new Redis(env.REDIS_URL, createRedisOptions(true));
  client.on('error', (err) => {
    logger.error({ err }, 'BullMQ Redis connection error');
  });
  return client;
}

export async function closeRedis(): Promise<void> {
  if (redis.status !== 'end') {
    await redis.quit().catch(() => redis.disconnect());
  }
}
