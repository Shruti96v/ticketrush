import { Request, Response } from 'express';
import { eventService } from '../services/event.service';
import { holdService } from '../services/hold.service';
import { seatRepository } from '../repositories/seat.repository';
import { ConflictError, NotFoundError, UnauthorizedError } from '../utils/errors';

export async function listEvents(req: Request, res: Response): Promise<void> {
  const isAdmin = req.user?.role === 'admin';
  const query = req.query as {
    city?: string;
    category?: string;
    search?: string;
    status?: 'DRAFT' | 'PUBLISHED' | 'CANCELLED';
    limit?: number;
    offset?: number;
  };

  const result = await eventService.listEvents({
    ...query,
    includeAllStatuses: isAdmin && !query.status,
  });

  res.setHeader('X-Cache', result.cacheHit ? 'HIT' : 'MISS');
  res.status(200).json({ success: true, data: { events: result.events } });
}

export async function getEvent(req: Request, res: Response): Promise<void> {
  const event = await eventService.getEventById(req.params.eventId);
  res.status(200).json({ success: true, data: { event } });
}

export async function getSeats(req: Request, res: Response): Promise<void> {
  const seatMap = await eventService.getSeatAvailability(req.params.eventId, req.user?.id);
  res.setHeader('X-Cache', seatMap.cacheHit ? 'HIT' : 'MISS');
  res.status(200).json({ success: true, data: seatMap });
}

export async function createEvent(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  const created = await eventService.createEvent({
    ...req.body,
    createdBy: req.user.id,
  });
  res.status(201).json({ success: true, data: created });
}

export async function updateEventStatus(req: Request, res: Response): Promise<void> {
  const updated = await eventService.updateEventStatus(req.params.eventId, req.body.status);
  res.status(200).json({ success: true, data: { event: updated } });
}

export async function holdSeats(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  const { eventId } = req.params;
  const seatIds: string[] = Array.from(new Set(req.body.seatIds));

  // Verify the event exists and all requested seats are currently AVAILABLE in PostgreSQL
  // before acquiring the 5-minute Redis hold lock.
  const event = await eventService.getEventById(eventId);
  if (!event) {
    throw new NotFoundError('Event not found');
  }

  const dbSeats = await seatRepository.findByIds(eventId, seatIds);
  if (dbSeats.length !== seatIds.length) {
    throw new NotFoundError('One or more selected seats do not exist for this event.');
  }

  const unavailable = dbSeats.filter((s) => s.status !== 'AVAILABLE');
  if (unavailable.length > 0) {
    throw new ConflictError(
      'One or more selected seats are already booked or reserved.',
      'SEAT_NOT_AVAILABLE',
      { seatIds: unavailable.map((s) => s.id) }
    );
  }

  const hold = await holdService.acquireHold(eventId, req.user.id, seatIds);
  res.status(201).json({
    success: true,
    data: {
      hold,
      seats: dbSeats.map((s) => ({
        id: s.id,
        label: s.label,
        rowLabel: s.row_label,
        seatNumber: s.seat_number,
        priceCents: s.price_cents,
      })),
      totalAmountCents: dbSeats.reduce((sum, s) => sum + s.price_cents, 0),
    },
  });
}

export async function releaseHold(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  await holdService.releaseHoldById(req.params.holdId, req.user.id);
  res.status(200).json({ success: true, data: { released: true } });
}
