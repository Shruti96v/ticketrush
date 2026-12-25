import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { validate } from '../middlewares/validate';
import { authenticate } from '../middlewares/auth';
import { authIpRateLimiter } from '../middlewares/rateLimit';
import { loginSchema, signupSchema } from '../validators/auth.validator';
import * as authController from '../controllers/auth.controller';

const router = Router();

router.post('/signup', authIpRateLimiter, validate({ body: signupSchema }), asyncHandler(authController.signup));
router.post('/login', authIpRateLimiter, validate({ body: loginSchema }), asyncHandler(authController.login));
router.get('/me', authenticate, asyncHandler(authController.me));

export default router;
