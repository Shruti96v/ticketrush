import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { validate } from '../middlewares/validate';
import { authenticate, optionalAuthenticate, requireRole } from '../middlewares/auth';
import { userActionRateLimiter } from '../middlewares/rateLimit';
import {
  createEventSchema,
  holdParamsSchema,
  holdSeatsSchema,
  listEventsQuerySchema,
  updateEventStatusSchema,
  uuidParamSchema,
} from '../validators/event.validator';
import * as eventController from '../controllers/event.controller';

const router = Router();

// Public browsing (with optional auth so viewers see which held seats belong to them)
router.get(
  '/',
  optionalAuthenticate,
  validate({ query: listEventsQuerySchema }),
  asyncHandler(eventController.listEvents)
);
router.get('/:eventId', validate({ params: uuidParamSchema }), asyncHandler(eventController.getEvent));
router.get(
  '/:eventId/seats',
  optionalAuthenticate,
  validate({ params: uuidParamSchema }),
  asyncHandler(eventController.getSeats)
);

// Authenticated seat hold operations
router.post(
  '/:eventId/holds',
  authenticate,
  userActionRateLimiter,
  validate({ params: uuidParamSchema, body: holdSeatsSchema }),
  asyncHandler(eventController.holdSeats)
);
router.delete(
  '/:eventId/holds/:holdId',
  authenticate,
  userActionRateLimiter,
  validate({ params: holdParamsSchema }),
  asyncHandler(eventController.releaseHold)
);

// Admin event management
router.post(
  '/',
  authenticate,
  requireRole('admin'),
  validate({ body: createEventSchema }),
  asyncHandler(eventController.createEvent)
);
router.patch(
  '/:eventId/status',
  authenticate,
  requireRole('admin'),
  validate({ params: uuidParamSchema, body: updateEventStatusSchema }),
  asyncHandler(eventController.updateEventStatus)
);

export default router;
