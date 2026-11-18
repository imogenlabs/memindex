import { randomUUID } from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID_MAX_LENGTH = 64;
const REQUEST_ID_SAFE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9\-_]{0,63}$/;

declare module 'express-serve-static-core' {
  interface Request {
    requestId?: string;
  }
}

export function requestIdMiddleware(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const inbound = req.header(REQUEST_ID_HEADER);
    const accepted = inbound && isAcceptableRequestId(inbound) ? inbound : randomUUID();
    req.requestId = accepted;
    res.setHeader('X-Request-Id', accepted);
    next();
  };
}

export function isAcceptableRequestId(value: string): boolean {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > REQUEST_ID_MAX_LENGTH) return false;
  return REQUEST_ID_SAFE_PATTERN.test(value);
}
