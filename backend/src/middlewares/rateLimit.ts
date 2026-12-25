import { NextFunction, Request, Response } from 'express';
import { redis } from '../config/redis';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { RedisKeys } from '../utils/redisKeys';
import { TooManyRequestsError } from '../utils/errors';

interface RateLimitOptions {
  scope: string;
  windowSeconds?: number;
  max: number;
  keyType: 'ip' | 'user';
}

// Atomic increment + set TTL on first hit so counters never live forever.
const RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('TTL', KEYS[1])
return { current, ttl }
`;

/**
 * Redis-backed fixed-window rate limiter supporting both per-IP and per-user limits.
 * Fails open (logs warning) if Redis is transiently unreachable so read traffic stays up.
 */
export function createRateLimiter(options: RateLimitOptions) {
  const windowSeconds = options.windowSeconds ?? env.RATE_LIMIT_WINDOW_SECONDS;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (env.RATE_LIMIT_DISABLED) {
      next();
      return;
    }

    let key: string;
    if (options.keyType === 'user') {
      if (!req.user?.id) {
        next();
        return;
      }
      key = RedisKeys.rateLimitUser(req.user.id, options.scope);
    } else {
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      key = RedisKeys.rateLimitIp(ip, options.scope);
    }

    try {
      const result = (await redis.eval(
        RATE_LIMIT_LUA,
        1,
        key,
        String(windowSeconds)
      )) as [number, number];

      const count = Number(result[0]);
      const ttl = Math.max(Number(result[1]), 1);
      const remaining = Math.max(options.max - count, 0);

      res.setHeader('X-RateLimit-Limit', String(options.max));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.floor(Date.now() / 1000) + ttl));

      if (count > options.max) {
        res.setHeader('Retry-After', String(ttl));
        next(
          new TooManyRequestsError(
            `Rate limit exceeded for ${options.keyType} on ${options.scope}. Retry in ${ttl}s.`,
            ttl
          )
        );
        return;
      }

      next();
    } catch (err) {
      logger.warn({ err, scope: options.scope }, 'Rate limiter degraded; allowing request');
      next();
    }
  };
}

export const globalIpRateLimiter = createRateLimiter({
  scope: 'global',
  max: env.RATE_LIMIT_IP_MAX,
  keyType: 'ip',
});

export const authIpRateLimiter = createRateLimiter({
  scope: 'auth',
  max: Math.max(20, Math.floor(env.RATE_LIMIT_IP_MAX / 4)),
  keyType: 'ip',
});

export const userActionRateLimiter = createRateLimiter({
  scope: 'booking',
  max: env.RATE_LIMIT_USER_MAX,
  keyType: 'user',
});
