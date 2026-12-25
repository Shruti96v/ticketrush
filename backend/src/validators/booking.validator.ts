import { z } from 'zod';

export const createBookingSchema = z
  .object({
    eventId: z.string().uuid('Invalid event ID'),
    holdId: z.string().uuid('Invalid hold ID').optional(),
    seatIds: z.array(z.string().uuid('Invalid seat ID')).min(1).max(10).optional(),
  })
  .refine((data) => Boolean(data.holdId || (data.seatIds && data.seatIds.length > 0)), {
    message: 'Provide either holdId or seatIds',
  });

export const bookingIdParamSchema = z.object({
  bookingId: z.string().uuid('Invalid booking ID'),
});

export const createOrderSchema = z.object({
  bookingId: z.string().uuid('Invalid booking ID'),
});

export const verifyPaymentSchema = z.object({
  bookingId: z.string().uuid('Invalid booking ID'),
  razorpayOrderId: z.string().min(1),
  razorpayPaymentId: z.string().min(1),
  razorpaySignature: z.string().min(1),
});

export const mockCompleteSchema = z.object({
  bookingId: z.string().uuid('Invalid booking ID'),
  razorpayOrderId: z.string().min(1),
});
