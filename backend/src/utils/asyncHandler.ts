import { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Wraps async Express handlers so rejected promises always flow into the
 * centralized error handler instead of hanging the request.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}
