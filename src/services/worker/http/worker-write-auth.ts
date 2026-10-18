import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { logger } from '../../../utils/logger.js';
import { WORKER_SECRET_HEADER } from '../../../shared/worker-auth.js';
import { isTrustedWorkerHost, trustedWorkerHostnames, type WorkerOriginPolicy } from './middleware.js';

export function createWorkerWriteAuth(secret: string, policy: WorkerOriginPolicy): RequestHandler {
  const trustedHosts = trustedWorkerHostnames(policy);
  const expected = Buffer.from(secret);
  return (req, res, next) => {
    // Protect every unsafe method, including auth handlers and future routes.
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const host = req.headers.host;
    const origin = req.headers.origin;
    if (!host || !isTrustedWorkerHost(host, trustedHosts) ||
        (origin !== undefined && origin !== `${req.protocol}://${host}` && !policy.allowedOrigins.includes(origin))) {
      logger.warn('SECURITY', 'Refused a worker write from an untrusted page', { origin, method: req.method, path: req.path });
      res.status(403).json({ error: 'Forbidden', message: 'Worker writes require the viewer origin' });
      return;
    }
    const supplied = req.header(WORKER_SECRET_HEADER);
    const actual = Buffer.from(supplied ?? '');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      logger.warn('SECURITY', 'Refused a worker write without the install secret', { method: req.method, path: req.path });
      res.status(401).json({ error: 'Unauthorized', message: 'Worker write secret required' });
      return;
    }
    next();
  };
}
