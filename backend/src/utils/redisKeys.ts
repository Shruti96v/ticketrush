import crypto from 'crypto';

/**
 * Centralized Redis keyspace builders so holds, caches, and rate limits
 * share one consistent namespace and cannot collide across domains.
 */
export const RedisKeys = {
  seatHold: (eventId: string, seatId: string) => `hold:event:${eventId}:seat:${seatId}`,
  holdSession: (holdId: string) => `hold:session:${holdId}`,

  eventsListCache: (filterHash: string) => `cache:events:list:${filterHash}`,
  eventsListIndex: () => 'cache:events:list:keys',
  eventDetailCache: (eventId: string) => `cache:event:${eventId}`,
  eventSeatsCache: (eventId: string) => `cache:event:${eventId}:seats`,
  adminDashboardCache: () => 'cache:admin:dashboard',

  rateLimitIp: (ip: string, scope: string) => `rl:ip:${scope}:${ip}`,
  rateLimitUser: (userId: string, scope: string) => `rl:user:${scope}:${userId}`,
};

export function hashObject(input: Record<string, unknown>): string {
  const canonical = JSON.stringify(
    Object.keys(input)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        if (input[key] !== undefined && input[key] !== '') {
          acc[key] = input[key];
        }
        return acc;
      }, {})
  );
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}
