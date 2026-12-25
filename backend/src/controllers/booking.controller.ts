import { Request, Response } from 'express';
import { bookingService } from '../services/booking.service';
import { UnauthorizedError } from '../utils/errors';

export async function createBooking(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  const idempotencyKeyHeader = req.headers['idempotency-key'];
  const idempotencyKey =
    typeof idempotencyKeyHeader === 'string' && idempotencyKeyHeader.trim().length > 0
      ? idempotencyKeyHeader.trim().slice(0, 128)
      : undefined;

  const result = await bookingService.createBooking({
    userId: req.user.id,
    eventId: req.body.eventId,
    holdId: req.body.holdId,
    seatIds: req.body.seatIds,
    idempotencyKey,
  });

  res.status(result.idempotentReplay ? 200 : 201).json({
    success: true,
    data: result,
  });
}

export async function listMyBookings(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  const bookings = await bookingService.listUserBookings(req.user.id);
  res.status(200).json({ success: true, data: { bookings } });
}

export async function getBooking(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  const booking = await bookingService.getBookingForUser(
    req.params.bookingId,
    req.user.id,
    req.user.role === 'admin'
  );
  res.status(200).json({ success: true, data: { booking } });
}

export async function cancelBooking(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  const booking = await bookingService.cancelBooking(
    req.params.bookingId,
    req.user.id,
    req.user.role === 'admin'
  );
  res.status(200).json({ success: true, data: { booking } });
}
