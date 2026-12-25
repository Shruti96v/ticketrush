import { bookingRepository } from '../repositories/booking.repository';
import { webhookEventRepository } from '../repositories/webhookEvent.repository';
import { notificationRepository } from '../repositories/notification.repository';
import { cacheService } from './cache.service';
import { RedisKeys } from '../utils/redisKeys';

export class AdminService {
  async getDashboard() {
    const cacheKey = RedisKeys.adminDashboardCache();
    const cached = await cacheService.getJson<Record<string, unknown>>(cacheKey);
    if (cached) {
      return { ...cached, cacheHit: true };
    }

    const [stats, recentWebhooks] = await Promise.all([
      bookingRepository.getAdminDashboardStats(),
      webhookEventRepository.listRecent(15),
    ]);

    const payload = {
      ...stats,
      recentWebhooks,
      generatedAt: new Date().toISOString(),
    };
    await cacheService.setJson(cacheKey, payload, 15);
    return { ...payload, cacheHit: false };
  }

  async getBookingNotifications(bookingId: string) {
    return notificationRepository.findByBookingId(bookingId);
  }
}

export const adminService = new AdminService();
