import { z } from 'zod';

export const uuidParamSchema = z.object({
  eventId: z.string().uuid('Invalid event ID'),
});

export const holdParamsSchema = z.object({
  eventId: z.string().uuid('Invalid event ID'),
  holdId: z.string().uuid('Invalid hold ID'),
});

export const listEventsQuerySchema = z.object({
  city: z.string().trim().max(120).optional(),
  category: z.string().trim().max(80).optional(),
  search: z.string().trim().max(120).optional(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'CANCELLED']).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const createEventSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(2000).default(''),
  venue: z.string().trim().min(2).max(200),
  city: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(80).default('Concert'),
  imageUrl: z.string().url().optional().nullable(),
  startsAt: z.string().datetime({ offset: true }),
  doorsOpenAt: z.string().datetime({ offset: true }).optional().nullable(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'CANCELLED']).optional(),
  sections: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        priceCents: z.number().int().positive().max(100_000_000),
        rowsCount: z.number().int().min(1).max(26),
        seatsPerRow: z.number().int().min(1).max(50),
      })
    )
    .min(1, 'At least one seat section is required')
    .max(10),
});

export const updateEventStatusSchema = z.object({
  status: z.enum(['DRAFT', 'PUBLISHED', 'CANCELLED']),
});

export const holdSeatsSchema = z.object({
  seatIds: z.array(z.string().uuid()).min(1, 'Select at least one seat').max(10),
});
