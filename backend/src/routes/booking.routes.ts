import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { authenticate } from '../middlewares/auth';
import { validate } from '../middlewares/validate';
import { userActionRateLimiter } from '../middlewares/rateLimit';
import { bookingIdParamSchema, createBookingSchema } from '../validators/booking.validator';
import * as bookingController from '../controllers/booking.controller';

const router = Router();

router.use(authenticate);

router.post(
  '/',
  userActionRateLimiter,
  validate({ body: createBookingSchema }),
  asyncHandler(bookingController.createBooking)
);
router.get('/me', asyncHandler(bookingController.listMyBookings));
router.get(
  '/:bookingId',
  validate({ params: bookingIdParamSchema }),
  asyncHandler(bookingController.getBooking)
);
router.post(
  '/:bookingId/cancel',
  userActionRateLimiter,
  validate({ params: bookingIdParamSchema }),
  asyncHandler(bookingController.cancelBooking)
);

export default router;
