import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { authenticate, requireRole } from '../middlewares/auth';
import { validate } from '../middlewares/validate';
import { bookingIdParamSchema } from '../validators/booking.validator';
import * as adminController from '../controllers/admin.controller';

const router = Router();

router.use(authenticate, requireRole('admin'));

router.get('/dashboard', asyncHandler(adminController.getDashboard));
router.get(
  '/bookings/:bookingId/notifications',
  validate({ params: bookingIdParamSchema }),
  asyncHandler(adminController.getBookingNotifications)
);

export default router;
