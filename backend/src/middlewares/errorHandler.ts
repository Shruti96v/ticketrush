import { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/errors';
import { logger } from '../config/logger';
import { env } from '../config/env';

interface PgError extends Error {
  code?: string;
  constraint?: string;
  detail?: string;
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404, 'ROUTE_NOT_FOUND'));
}

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const requestId = req.requestId;

  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error({ err, requestId, path: req.originalUrl }, 'Operational server error');
    }
    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
        ...(requestId ? { requestId } : {}),
      },
    });
    return;
  }

  // Map common PostgreSQL constraint errors to clean HTTP status codes.
  const pgErr = err as PgError;
  if (pgErr.code === '23505') {
    const isSeatConflict = pgErr.constraint === 'uq_booking_seats_active_seat';
    res.status(409).json({
      success: false,
      error: {
        code: isSeatConflict ? 'SEAT_ALREADY_BOOKED' : 'DUPLICATE_RESOURCE',
        message: isSeatConflict
          ? 'One or more selected seats have already been booked or reserved.'
          : 'A record with the same unique value already exists.',
        ...(requestId ? { requestId } : {}),
      },
    });
    return;
  }

  if (pgErr.code === '22P02') {
    res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_IDENTIFIER',
        message: 'Invalid identifier format.',
        ...(requestId ? { requestId } : {}),
      },
    });
    return;
  }

  // Malformed JSON body from express.json()
  if ((err as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body.',
        ...(requestId ? { requestId } : {}),
      },
    });
    return;
  }

  logger.error({ err, requestId, method: req.method, path: req.originalUrl }, 'Unhandled error');

  res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: env.NODE_ENV === 'production' ? 'An unexpected error occurred.' : err.message,
      ...(requestId ? { requestId } : {}),
    },
  });
}
