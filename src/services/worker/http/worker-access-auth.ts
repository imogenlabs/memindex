import { timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { logger } from '../../../utils/logger.js';
import { WORKER_SECRET_HEADER } from '../../../shared/worker-auth.js';
import { isTrustedWorkerHost, logRateLimitedDenial, trustedWorkerHostnames, type WorkerOriginPolicy } from './middleware.js';

const READ_METHODS = new Set(['GET', 'HEAD']);

// Everything not listed here needs the install secret. These hold no memory: the three probes,
// the viewer pages and the restart page. Static files (scripts, styles, images) are open by
// their extension; a route that returns data never ends in one.
const OPEN_READ_PATHS = new Set(['/api/health', '/api/readiness', '/api/ready', '/health', '/', '/tv', '/tv.html', '/restart']);
const STATIC_FILE = /\.(?:js|mjs|css|map|html|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|eot)$/;
const API_PREFIXES = ['/api', '/v1', '/stream'];

export const READ_REFUSED_MESSAGE =
  'Reading memory from the worker needs the install secret. If a tool of yours sent this request, restart it or run npx memindex update: versions before this one did not send it.';

// Plugins before 1.4.0 never send the secret on a read. Their session-start hook shows a plain-text
// answer as it is (and drops a JSON one), so it gets words that tell the person what to do.
export const OLDER_SESSION_CONTEXT_MESSAGE =
  'MemIndex cannot show past notes in this session: its plugin did not send the install secret that the running MemIndex worker needs. Plugins before 1.4.0 do not send it. Run npx memindex update, then start a new session.';
const CONTEXT_INJECT_PATH = '/api/context/inject';

export interface WorkerAccessAuthOptions {
  // A remote Observation TV carries its own read-only token instead of the install secret.
  acceptsRemoteRead?: (req: Request) => boolean;
}

// Express matches routes case-insensitively and ignores a trailing slash, so the check must too.
function canonicalPath(path: string): string {
  const lower = path.toLowerCase();
  return lower.length > 1 && lower.endsWith('/') ? lower.slice(0, -1) : lower;
}

function readIsOpen(path: string): boolean {
  const canonical = canonicalPath(path);
  if (OPEN_READ_PATHS.has(canonical)) return true;
  return STATIC_FILE.test(canonical) && !API_PREFIXES.some(prefix => canonical === prefix || canonical.startsWith(`${prefix}/`));
}

export function createWorkerAccessAuth(
  secret: string,
  policy: WorkerOriginPolicy,
  options: WorkerAccessAuthOptions = {},
): RequestHandler {
  const trustedHosts = trustedWorkerHostnames(policy);
  const expected = Buffer.from(secret);
  const hasSecret = (req: Request): boolean => {
    const actual = Buffer.from(req.header(WORKER_SECRET_HEADER) ?? '');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
  let olderSessionLogged = false;
  return (req, res, next) => {
    const authenticated = hasSecret(req);
    res.locals.workerAuthenticated = authenticated;
    if (req.method === 'OPTIONS') return next();
    if (READ_METHODS.has(req.method)) {
      if (readIsOpen(req.path) || authenticated) return next();
      if (options.acceptsRemoteRead?.(req)) {
        logger.debug('SECURITY', 'Allowed a worker read with the Observation TV token', { path: req.path });
        return next();
      }
      logRateLimitedDenial('local-read', 'Refused a worker read without the install secret', { method: req.method, path: req.path });
      if (!olderSessionLogged) {
        olderSessionLogged = true;
        logger.warn('SECURITY', 'A session asked to read memory without the install secret. MemIndex plugins before 1.4.0 do not send it: such a session still runs, but shows no past notes until it is updated (npx memindex update) and restarted. Logged once per worker.', { path: req.path });
      }
      if (canonicalPath(req.path) === CONTEXT_INJECT_PATH) {
        res.status(401).type('text/plain').send(OLDER_SESSION_CONTEXT_MESSAGE);
        return;
      }
      res.status(401).json({ error: 'Unauthorized', message: READ_REFUSED_MESSAGE });
      return;
    }
    const host = req.headers.host;
    const origin = req.headers.origin;
    if (!host || !isTrustedWorkerHost(host, trustedHosts) ||
        (origin !== undefined && origin !== `${req.protocol}://${host}` && !policy.allowedOrigins.includes(origin))) {
      logRateLimitedDenial('local-write-origin', 'Refused a worker write from an untrusted page', { origin, method: req.method, path: req.path });
      res.status(403).json({ error: 'Forbidden', message: 'Worker writes require the viewer origin' });
      return;
    }
    if (!authenticated) {
      logRateLimitedDenial('local-write', 'Refused a worker write without the install secret', { method: req.method, path: req.path });
      res.status(401).json({ error: 'Unauthorized', message: 'Worker write secret required' });
      return;
    }
    next();
  };
}
