import { Request, Response } from 'express';
import { adminService } from '../services/admin.service';

export async function getDashboard(_req: Request, res: Response): Promise<void> {
  const dashboard = await adminService.getDashboard();
  res.setHeader('X-Cache', dashboard.cacheHit ? 'HIT' : 'MISS');
  res.status(200).json({ success: true, data: dashboard });
}

export async function getBookingNotifications(req: Request, res: Response): Promise<void> {
  const notifications = await adminService.getBookingNotifications(req.params.bookingId);
  res.status(200).json({ success: true, data: { notifications } });
}
