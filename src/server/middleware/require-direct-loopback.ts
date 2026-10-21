import type { NextFunction, Request, Response } from 'express';
import { logger } from '../../utils/logger.js';
import {
  hasForwardedClientHeaders,
  hasLoopbackHostHeader,
  isLocalhost,
} from './request-auth-helpers.js';

export function requireDirectLoopback(req: Request, res: Response, next: NextFunction): void {
  if (isLocalhost(req) && !hasForwardedClientHeaders(req) && hasLoopbackHostHeader(req)) {
    next();
    return;
  }
  logger.warn('SECURITY', 'Admin endpoint access denied - not a direct loopback request', {
    endpoint: req.path,
    method: req.method,
  });
  res.status(403).json({
    error: 'Forbidden',
    message: 'Admin endpoints are only accessible from localhost',
  });
}
