import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

// Load backend/.env first, falling back to repo root .env for monorepo convenience.
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '..', '.env') });

const boolFromEnv = (defaultVal: boolean) =>
  z
    .string()
    .optional()
    .transform((val) => {
      if (val === undefined || val === '') return defaultVal;
      return ['true', '1', 'yes'].includes(val.toLowerCase());
    });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),

  DATABASE_URL: z.string().min(1).default('postgresql://ticketrush:ticketrush@localhost:5432/ticketrush'),
  DB_POOL_MAX: z.coerce.number().int().positive().default(20),

  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_SECRET: z.string().min(16).default('ticketrush-dev-secret-change-me-in-production-min-32-chars'),
  JWT_EXPIRES_IN: z.string().default('24h'),
  JWT_ISSUER: z.string().default('ticketrush-api'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(14).default(10),

  SEAT_HOLD_TTL_SECONDS: z.coerce.number().int().min(10).max(1800).default(300),
  MAX_SEATS_PER_BOOKING: z.coerce.number().int().min(1).max(20).default(10),

  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(60),
  RATE_LIMIT_IP_MAX: z.coerce.number().int().min(1).default(120),
  RATE_LIMIT_USER_MAX: z.coerce.number().int().min(1).default(60),
  RATE_LIMIT_DISABLED: boolFromEnv(false),

  RAZORPAY_KEY_ID: z.string().default('rzp_test_mock_key_id'),
  RAZORPAY_KEY_SECRET: z.string().default('rzp_test_mock_key_secret'),
  RAZORPAY_WEBHOOK_SECRET: z.string().default('rzp_webhook_mock_secret'),
  RAZORPAY_MOCK_MODE: boolFromEnv(true),

  EMAIL_MODE: z.enum(['mock', 'smtp']).default('mock'),
  EMAIL_FROM: z.string().default('tickets@ticketrush.local'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),

  EXPIRY_SWEEP_INTERVAL_MS: z.coerce.number().int().min(5000).default(60000),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
