import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { authenticate } from '../middlewares/auth';
import { validate } from '../middlewares/validate';
import { userActionRateLimiter } from '../middlewares/rateLimit';
import {
  createOrderSchema,
  mockCompleteSchema,
  verifyPaymentSchema,
} from '../validators/booking.validator';
import * as paymentController from '../controllers/payment.controller';

const router = Router();

// Note: POST /webhook is mounted directly in app.ts with express.raw() so the exact
// raw bytes are preserved for Razorpay HMAC SHA-256 signature verification.
router.use(authenticate);

router.post(
  '/create-order',
  userActionRateLimiter,
  validate({ body: createOrderSchema }),
  asyncHandler(paymentController.createOrder)
);
router.post(
  '/verify',
  userActionRateLimiter,
  validate({ body: verifyPaymentSchema }),
  asyncHandler(paymentController.verifyPayment)
);
router.post(
  '/mock-complete',
  userActionRateLimiter,
  validate({ body: mockCompleteSchema }),
  asyncHandler(paymentController.mockCompletePayment)
);

export default router;
