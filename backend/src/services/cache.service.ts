import { redis } from '../config/redis';
import { logger } from '../config/logger';
import { RedisKeys } from '../utils/redisKeys';

export class CacheService {
  async getJson<T>(key: string): Promise<T | null> {
    try {
      const raw = await redis.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch (err) {
      logger.warn({ err, key }, 'Redis cache read failed; falling back to DB');
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (err) {
      logger.warn({ err, key }, 'Redis cache write failed');
    }
  }

  /**
   * Tracks list cache keys inside a Redis Set so invalidation deletes all filter
   * variants in O(k) without running a blocking KEYS * scan.
   */
  async setEventListCache(key: string, value: unknown, ttlSeconds = 60): Promise<void> {
    try {
      const indexKey = RedisKeys.eventsListIndex();
      await redis
        .multi()
        .set(key, JSON.stringify(value), 'EX', ttlSeconds)
        .sadd(indexKey, key)
        .expire(indexKey, 3600)
        .exec();
    } catch (err) {
      logger.warn({ err, key }, 'Failed to write event list cache');
    }
  }

  async invalidateEventLists(): Promise<void> {
    try {
      const indexKey = RedisKeys.eventsListIndex();
      const keys = await redis.smembers(indexKey);
      if (keys.length > 0) {
        await redis.del(...keys, indexKey);
      } else {
        await redis.del(indexKey);
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to invalidate event list cache');
    }
  }

  async invalidateEvent(eventId: string): Promise<void> {
    try {
      await redis.del(
        RedisKeys.eventDetailCache(eventId),
        RedisKeys.eventSeatsCache(eventId),
        RedisKeys.adminDashboardCache()
      );
      await this.invalidateEventLists();
    } catch (err) {
      logger.warn({ err, eventId }, 'Failed to invalidate event cache');
    }
  }

  async invalidateSeatMap(eventId: string): Promise<void> {
    try {
      await redis.del(RedisKeys.eventSeatsCache(eventId), RedisKeys.adminDashboardCache());
    } catch (err) {
      logger.warn({ err, eventId }, 'Failed to invalidate seat map cache');
    }
  }

  async invalidateAdminDashboard(): Promise<void> {
    try {
      await redis.del(RedisKeys.adminDashboardCache());
    } catch (err) {
      logger.warn({ err }, 'Failed to invalidate admin dashboard cache');
    }
  }
}

export const cacheService = new CacheService();
