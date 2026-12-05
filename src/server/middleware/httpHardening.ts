import type { NextFunction, Request, Response } from 'express';
import { logger } from '../logger.ts';

/**
 * Adds baseline defensive HTTP headers compatible with embedded preview iframes.
 */
export function securityHeadersMiddleware(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  next();
}

/**
 * Final Express error handler returning sanitized JSON instead of default HTML stack traces.
 */
export function apiErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const typed = err as {
    type?: string;
    status?: number;
    statusCode?: number;
    message?: string;
  } | null;

  if (typed?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return;
  }

  if (typed?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request payload is too large.' });
    return;
  }

  const rawStatus = Number(typed?.status ?? typed?.statusCode);
  const status =
    Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;

  if (status >= 500) {
    logger.error('HTTP', `Unhandled ${req.method} ${req.originalUrl || req.url} error`, err);
    res.status(status).json({ error: 'Internal server error.' });
    return;
  }

  const message =
    typeof typed?.message === 'string' && typed.message.trim()
      ? typed.message.trim()
      : 'Bad request.';
  res.status(status).json({ error: message });
}
