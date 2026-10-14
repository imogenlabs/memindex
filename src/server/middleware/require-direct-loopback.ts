// SPDX-License-Identifier: Apache-2.0

import type { NextFunction, Request, Response } from 'express';
import { logger } from '../../utils/logger.js';
import {
  hasForwardedClientHeaders,
  hasLoopbackHostHeader,
  isLocalhost,
} from './request-auth-helpers.js';

// Guard for the operator-only /api/admin/* routes on a hosted server.
//
// "The socket is loopback" is not enough there: a reverse proxy on the same
// machine reaches the server from 127.0.0.1, which would hand restart and
// shutdown to anyone who can reach the proxy. The request has to look like it
// was typed on the machine itself: loopback peer, no forwarding headers, and a
// loopback Host. (The local worker keeps the looser check in
// services/worker/http/middleware.ts, because its CLI may be configured with
// another host name.)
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
