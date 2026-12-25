import crypto from 'crypto';
import { redis } from '../config/redis';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { RedisKeys } from '../utils/redisKeys';
import { ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';

export interface HoldSession {
  holdId: string;
  userId: string;
  eventId: string;
  seatIds: string[];
  expiresAt: string;
  ttlSeconds: number;
}

/**
 * Atomic multi-seat hold acquisition script.
 * Returns { 1, "" } on success, or { 0, conflictingKey } on first conflict.
 * Because Lua executes single-threaded inside Redis, all requested seats are
 * checked and locked together with zero partial holds.
 */
const ACQUIRE_HOLD_LUA = `
local userId = ARGV[1]
local tokenValue = ARGV[2]
local ttl = tonumber(ARGV[3])

for i = 1, #KEYS do
  local existing = redis.call('GET', KEYS[i])
  if existing then
    local sep = string.find(existing, ':')
    local ownerId = sep and string.sub(existing, sep + 1) or ''
    if ownerId ~= userId then
      return { 0, KEYS[i] }
    end
  end
end

for i = 1, #KEYS do
  redis.call('SET', KEYS[i], tokenValue, 'EX', ttl)
end

return { 1, '' }
`;

/**
 * Releases seat keys only if they are currently owned by the caller (userId)
 * or match the expected holdId token, preventing a user from unlocking someone else's hold.
 */
const RELEASE_HOLD_LUA = `
local expectedToken = ARGV[1]
local userId = ARGV[2]
local released = 0

for i = 1, #KEYS do
  local existing = redis.call('GET', KEYS[i])
  if existing then
    if expectedToken == '' then
      local sep = string.find(existing, ':')
      local ownerId = sep and string.sub(existing, sep + 1) or ''
      if ownerId == userId then
        redis.call('DEL', KEYS[i])
        released = released + 1
      end
    elseif existing == expectedToken then
      redis.call('DEL', KEYS[i])
      released = released + 1
    end
  end
end

return released
`;

export function parseHoldValue(raw: string): { holdId: string; userId: string } | null {
  const idx = raw.indexOf(':');
  if (idx <= 0 || idx === raw.length - 1) return null;
  return {
    holdId: raw.slice(0, idx),
    userId: raw.slice(idx + 1),
  };
}

export class HoldService {
  async acquireHold(
    eventId: string,
    userId: string,
    seatIds: string[],
    ttlSeconds = env.SEAT_HOLD_TTL_SECONDS
  ): Promise<HoldSession> {
    const uniqueSeatIds = Array.from(new Set(seatIds)).sort();
    const holdId = crypto.randomUUID();
    const tokenValue = `${holdId}:${userId}`;
    const keys = uniqueSeatIds.map((seatId) => RedisKeys.seatHold(eventId, seatId));

    const result = (await redis.eval(
      ACQUIRE_HOLD_LUA,
      keys.length,
      ...keys,
      userId,
      tokenValue,
      String(ttlSeconds)
    )) as [number, string];

    if (Number(result[0]) !== 1) {
      const conflictingKey = result[1];
      const conflictingSeatId = conflictingKey.split(':').pop();
      throw new ConflictError(
        'One or more selected seats are currently held by another user.',
        'SEAT_HELD',
        { conflictingSeatId }
      );
    }

    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    const session: HoldSession = {
      holdId,
      userId,
      eventId,
      seatIds: uniqueSeatIds,
      expiresAt,
      ttlSeconds,
    };

    await redis.set(RedisKeys.holdSession(holdId), JSON.stringify(session), 'EX', ttlSeconds);
    return session;
  }

  async getHoldSession(holdId: string): Promise<HoldSession | null> {
    const raw = await redis.get(RedisKeys.holdSession(holdId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as HoldSession;
    } catch {
      return null;
    }
  }

  async validateHoldOwnership(
    holdId: string,
    userId: string,
    eventId: string,
    expectedSeatIds?: string[]
  ): Promise<HoldSession> {
    const session = await this.getHoldSession(holdId);
    if (!session) {
      throw new NotFoundError('Seat hold has expired or does not exist. Please re-select seats.');
    }
    if (session.userId !== userId) {
      throw new ForbiddenError('This seat hold belongs to another user.');
    }
    if (session.eventId !== eventId) {
      throw new ConflictError('Seat hold does not match this event.', 'HOLD_EVENT_MISMATCH');
    }

    if (expectedSeatIds && expectedSeatIds.length > 0) {
      const heldSet = new Set(session.seatIds);
      const mismatch = expectedSeatIds.some((id) => !heldSet.has(id));
      if (mismatch) {
        throw new ConflictError(
          'Requested seats do not match your active hold.',
          'HOLD_SEAT_MISMATCH'
        );
      }
    }

    // Double-check every per-seat key is still intact in Redis.
    const keys = session.seatIds.map((seatId) => RedisKeys.seatHold(eventId, seatId));
    const values = await redis.mget(...keys);
    const expectedToken = `${holdId}:${userId}`;
    const missing = values.some((val) => val !== expectedToken);
    if (missing) {
      throw new ConflictError(
        'One or more held seats expired before checkout.',
        'HOLD_EXPIRED'
      );
    }

    return session;
  }

  /**
   * Ensures no OTHER user currently holds any of the requested seats in Redis.
   * Used when a caller invokes booking directly without an explicit holdId.
   */
  async assertNoForeignHolds(eventId: string, userId: string, seatIds: string[]): Promise<void> {
    if (seatIds.length === 0) return;
    try {
      const keys = seatIds.map((seatId) => RedisKeys.seatHold(eventId, seatId));
      const values = await redis.mget(...keys);
      for (let i = 0; i < values.length; i++) {
        const raw = values[i];
        if (!raw) continue;
        const parsed = parseHoldValue(raw);
        if (parsed && parsed.userId !== userId) {
          throw new ConflictError(
            'One or more selected seats are currently held by another user.',
            'SEAT_HELD',
            { conflictingSeatId: seatIds[i] }
          );
        }
      }
    } catch (err) {
      if (err instanceof ConflictError) throw err;
      // Fail open on transient Redis error because PostgreSQL FOR UPDATE + unique index
      // remain the authoritative source of truth.
      logger.warn({ err, eventId }, 'Redis hold check degraded; falling back to PostgreSQL lock');
    }
  }

  async releaseHoldById(holdId: string, userId: string): Promise<void> {
    const session = await this.getHoldSession(holdId);
    if (!session) return;
    if (session.userId !== userId) {
      throw new ForbiddenError('Cannot release another user\'s seat hold.');
    }
    const keys = session.seatIds.map((seatId) => RedisKeys.seatHold(session.eventId, seatId));
    const expectedToken = `${holdId}:${userId}`;
    await redis.eval(RELEASE_HOLD_LUA, keys.length, ...keys, expectedToken, userId);
    await redis.del(RedisKeys.holdSession(holdId));
  }

  async clearSeatHoldsForce(eventId: string, seatIds: string[], holdId?: string | null): Promise<void> {
    try {
      const keys = seatIds.map((seatId) => RedisKeys.seatHold(eventId, seatId));
      if (keys.length > 0) {
        await redis.del(...keys);
      }
      if (holdId) {
        await redis.del(RedisKeys.holdSession(holdId));
      }
    } catch (err) {
      logger.warn({ err, eventId }, 'Failed to force-clear Redis seat holds');
    }
  }

  /**
   * Reads live hold owners for a batch of seats in one MGET round-trip.
   */
  async getHoldMap(
    eventId: string,
    seatIds: string[]
  ): Promise<Map<string, { holdId: string; userId: string }>> {
    const result = new Map<string, { holdId: string; userId: string }>();
    if (seatIds.length === 0) return result;
    try {
      const keys = seatIds.map((seatId) => RedisKeys.seatHold(eventId, seatId));
      const values = await redis.mget(...keys);
      for (let i = 0; i < values.length; i++) {
        const raw = values[i];
        if (!raw) continue;
        const parsed = parseHoldValue(raw);
        if (parsed) {
          result.set(seatIds[i], parsed);
        }
      }
    } catch (err) {
      logger.warn({ err, eventId }, 'Failed to overlay Redis holds on seat map');
    }
    return result;
  }
}

export const holdService = new HoldService();
