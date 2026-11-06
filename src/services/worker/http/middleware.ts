
import express, { Request, Response, NextFunction, RequestHandler } from 'express';
import path from 'path';
import { isIP } from 'net';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { getPackageRoot } from '../../../shared/paths.js';
import {
  hasForwardedClientHeaders,
  isLocalhost,
  parseBearerToken,
  parseHostWithoutPort,
} from '../../../server/middleware/request-auth-helpers.js';
import { logger } from '../../../utils/logger.js';
import { redactForLog } from '../../../utils/redaction.js';
import { WORKER_SECRET_HEADER } from '../../../shared/worker-auth.js';

export function createMiddleware(): RequestHandler[] {
  const middlewares: RequestHandler[] = [];

  middlewares.push(express.json({ limit: '5mb' }));

  middlewares.push((req: Request, res: Response, next: NextFunction) => {
    const staticExtensions = ['.html', '.js', '.css', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.ttf', '.eot'];
    const isStaticAsset = staticExtensions.some(ext => req.path.endsWith(ext));
    const isPollingEndpoint = req.path === '/api/logs'; 
    if (req.path.startsWith('/health') || req.path === '/' || isStaticAsset || isPollingEndpoint) {
      return next();
    }

    const start = Date.now();
    const requestId = `${req.method}-${Date.now()}`;

    const bodySummary = summarizeRequestBody(req.method, req.path, req.body);
    logger.debug('HTTP', `→ ${req.method} ${req.path}`, { requestId }, bodySummary);

    const originalSend = res.send.bind(res);
    res.send = function(body: any) {
      const duration = Date.now() - start;
      logger.debug('HTTP', `← ${res.statusCode} ${req.path}`, { requestId, duration: `${duration}ms` });
      return originalSend(body);
    };

    next();
  });

  const packageRoot = getPackageRoot();
  const uiDir = path.join(packageRoot, 'plugin', 'ui');
  middlewares.push(express.static(uiDir));

  return middlewares;
}

export interface WorkerOriginPolicy {
  allowedOrigins: string[];
  workerHost: string;
}

export function parseAllowedOriginsSetting(value: string): string[] {
  return value
    .split(',')
    .map(origin => origin.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
}

export function buildWorkerOriginPolicy(settings: {
  MEMINDEX_ALLOWED_ORIGINS?: string;
  MEMINDEX_WORKER_HOST?: string;
  MEMINDEX_PUBLIC_URL?: string;
}): WorkerOriginPolicy {
  const allowedOrigins = parseAllowedOriginsSetting(settings.MEMINDEX_ALLOWED_ORIGINS ?? '');
  const publicUrl = (settings.MEMINDEX_PUBLIC_URL ?? '').trim();
  if (publicUrl) {
    try {
      allowedOrigins.push(new URL(publicUrl).origin.toLowerCase());
    } catch {
    }
  }
  return { allowedOrigins, workerHost: settings.MEMINDEX_WORKER_HOST ?? '' };
}

export function isLocalhostOrigin(origin: string): boolean {
  return origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:');
}

function isSameHostOrigin(origin: string, rawHost: string | undefined): boolean {
  if (!rawHost) return false;
  try {
    return new URL(origin).host === rawHost.trim().toLowerCase();
  } catch {
    return false;
  }
}

const LOOPBACK_URL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isOwnPageOrigin(origin: string, rawHost: string | undefined, policy: WorkerOriginPolicy): boolean {
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false;
  if (policy.allowedOrigins.includes(originUrl.origin)) return true;
  if (!rawHost) return false;
  if (isSameHostOrigin(origin, rawHost)) return true;
  let hostUrl: URL;
  try {
    hostUrl = new URL(`${originUrl.protocol}//${rawHost.trim().toLowerCase()}`);
  } catch {
    return false;
  }
  return LOOPBACK_URL_HOSTNAMES.has(originUrl.hostname)
    && LOOPBACK_URL_HOSTNAMES.has(hostUrl.hostname)
    && originUrl.port === hostUrl.port;
}

export function createForeignPageDeleteGuard(policy: WorkerOriginPolicy): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (req.method !== 'DELETE' || origin === undefined || isOwnPageOrigin(origin, req.headers.host, policy)) {
      next();
      return;
    }
    logger.warn('SECURITY', 'Refused a DELETE from a page other than the viewer', { origin, method: req.method, path: req.path });
    res.status(403).json({
      error: 'Forbidden',
      message: 'Deletes are accepted only from the memindex viewer itself (or an origin in MEMINDEX_ALLOWED_ORIGINS), not from other pages.',
    });
  };
}

const ALWAYS_TRUSTED_HOSTNAMES = ['localhost', 'host.docker.internal'];

export function trustedWorkerHostnames(policy: WorkerOriginPolicy): Set<string> {
  const names = new Set(ALWAYS_TRUSTED_HOSTNAMES);
  const workerHost = policy.workerHost.trim().toLowerCase();
  if (workerHost) names.add(workerHost);
  for (const origin of policy.allowedOrigins) {
    try {
      names.add(new URL(origin).hostname.toLowerCase());
    } catch {
    }
  }
  return names;
}

export function isTrustedWorkerHost(rawHost: string | undefined, trustedHostnames: Set<string>): boolean {
  if (!rawHost) return true;
  const host = parseHostWithoutPort(rawHost);
  if (isIP(host) !== 0) return true;
  if (host.endsWith('.localhost')) return true;
  return trustedHostnames.has(host);
}

export function createWorkerHostGuard(policy: WorkerOriginPolicy): RequestHandler {
  const trustedHostnames = trustedWorkerHostnames(policy);
  return (req: Request, res: Response, next: NextFunction): void => {
    const rawHost = req.headers.host;
    if (isTrustedWorkerHost(rawHost, trustedHostnames)) {
      next();
      return;
    }
    const host = parseHostWithoutPort(rawHost ?? '');
    logger.warn('SECURITY', 'Refused a request whose Host is not a trusted name (DNS rebinding check)', {
      host,
      method: req.method,
      path: req.path,
    });
    res.status(403).json({
      error: 'Forbidden',
      message: `Host "${host}" is not trusted. To reach the worker by this name, add its origin (for example http://${rawHost}) to MEMINDEX_ALLOWED_ORIGINS and restart the worker.`,
    });
  };
}

export function createCorsMiddleware(policy?: WorkerOriginPolicy): RequestHandler {
  const allowedOrigins = new Set(policy?.allowedOrigins ?? []);
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (origin) {
      const allowed = isLocalhostOrigin(origin)
        || allowedOrigins.has(origin.toLowerCase())
        || (policy !== undefined && isSameHostOrigin(origin, req.headers.host));
      if (!allowed) {
        res.status(403).json({ error: 'Forbidden', message: 'CORS not allowed' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE');
      res.setHeader('Access-Control-Allow-Headers', `Content-Type,Authorization,X-Requested-With,${WORKER_SECRET_HEADER}`);
      res.status(204).end();
      return;
    }
    next();
  };
}

export function requireLocalhost(req: Request, res: Response, next: NextFunction): void {
  const clientIp = req.ip || req.connection.remoteAddress || '';
  const isLocalhost =
    clientIp === '127.0.0.1' ||
    clientIp === '::1' ||
    clientIp === '::ffff:127.0.0.1' ||
    clientIp === 'localhost';

  if (!isLocalhost || hasForwardedClientHeaders(req)) {
    logger.warn('SECURITY', 'Admin endpoint access denied - not localhost', {
      endpoint: req.path,
      clientIp,
      method: req.method
    });
    res.status(403).json({
      error: 'Forbidden',
      message: 'Admin endpoints are only accessible from localhost'
    });
    return;
  }

  next();
}

export interface RemoteReadOnlyOptions {
  getToken: () => string;
}

const REMOTE_READABLE_PATHS: ReadonlySet<string> = new Set([
  '/tv',
  '/tv.html',
  '/stream',
  '/api/observations',
]);

const REMOTE_READABLE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

export function generateTvToken(): string {
  return randomBytes(32).toString('base64url');
}

function safeEqualSecret(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  if (a.length !== b.length) {
    return false;
  }
  try {
    return timingSafeEqual(a, b);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SECURITY', 'timing-safe secret comparison failed', {}, err);
    return false;
  }
}

export type RemoteAccessDecision =
  | { allow: true }
  | { allow: false; status: 403 | 404 | 401; reason: 'method' | 'path' | 'token' };

export function decideRemoteAccess(input: {
  method: string;
  path: string;
  presentedToken: string | null;
  expectedToken: string;
}): RemoteAccessDecision {
  if (!REMOTE_READABLE_METHODS.has(input.method.toUpperCase())) {
    return { allow: false, status: 403, reason: 'method' };
  }

  if (!REMOTE_READABLE_PATHS.has(input.path)) {
    return { allow: false, status: 404, reason: 'path' };
  }

  if (!input.expectedToken || !input.presentedToken) {
    return { allow: false, status: 401, reason: 'token' };
  }
  if (!safeEqualSecret(input.presentedToken, input.expectedToken)) {
    return { allow: false, status: 401, reason: 'token' };
  }

  return { allow: true };
}

const REMOTE_DENIAL_WARN_LIMIT = 10;
const REMOTE_DENIAL_IP_LIMIT = 512;
const REMOTE_DENIAL_WINDOW_MS = 60_000;
const remoteDenialCounts = new Map<string, { count: number; windowStart: number }>();

function logRemoteDenial(fields: { path: string; method: string; clientIp: string; reason: string }): void {
  logRateLimitedDenial(fields.clientIp, 'Remote request denied', fields);
}

// Warn on the first few refusals per source each minute, then drop to debug, so a program that
// keeps retrying cannot fill the log.
export function logRateLimitedDenial(source: string, message: string, fields: Record<string, unknown>): void {
  const now = Date.now();
  let entry = remoteDenialCounts.get(source);
  if (entry && now - entry.windowStart > REMOTE_DENIAL_WINDOW_MS) {
    entry.count = 0;
    entry.windowStart = now;
  }
  if (!entry) {
    if (remoteDenialCounts.size >= REMOTE_DENIAL_IP_LIMIT) {
      let oldestIp: string | null = null;
      let oldestStart = Infinity;
      for (const [ip, seen] of remoteDenialCounts) {
        if (now - seen.windowStart > REMOTE_DENIAL_WINDOW_MS) {
          remoteDenialCounts.delete(ip);
        } else if (seen.windowStart < oldestStart) {
          oldestStart = seen.windowStart;
          oldestIp = ip;
        }
      }
      if (oldestIp !== null && remoteDenialCounts.size >= REMOTE_DENIAL_IP_LIMIT) {
        remoteDenialCounts.delete(oldestIp);
      }
    }
    entry = { count: 0, windowStart: now };
    remoteDenialCounts.set(source, entry);
  }
  entry.count += 1;
  if (entry.count <= REMOTE_DENIAL_WARN_LIMIT) {
    logger.warn('SECURITY', message, fields);
  } else {
    logger.debug('SECURITY', message, fields);
  }
}

function readQueryToken(req: Request): string | null {
  const raw = req.query?.token;
  if (Array.isArray(raw) || typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function allowsRemoteTvRead(req: Request, expectedToken: string): boolean {
  if (isLocalhost(req) && !hasForwardedClientHeaders(req)) return false;
  return decideRemoteAccess({
    method: req.method,
    path: req.path,
    presentedToken: parseBearerToken(req.header('authorization') ?? '')
      || req.header('x-api-key')?.trim()
      || readQueryToken(req)
      || null,
    expectedToken,
  }).allow;
}

export function createRemoteReadOnlyGuard(options: RemoteReadOnlyOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (isLocalhost(req) && !hasForwardedClientHeaders(req)) {
      next();
      return;
    }

    const clientIp = req.ip || req.socket.remoteAddress || '';

    const presentedToken =
      parseBearerToken(req.header('authorization') ?? '')
      || req.header('x-api-key')?.trim()
      || readQueryToken(req)
      || null;

    const decision = decideRemoteAccess({
      method: req.method,
      path: req.path,
      presentedToken,
      expectedToken: options.getToken(),
    });

    if (!decision.allow) {
      logRemoteDenial({
        path: req.path,
        method: req.method,
        clientIp,
        reason: decision.reason,
      });
      if (decision.status === 404) {
        res.status(404).json({ error: 'Not found' });
      } else if (decision.status === 403) {
        res.status(403).json({
          error: 'Forbidden',
          message: 'Observation TV remote access is read-only'
        });
      } else {
        res.status(401).json({
          error: 'Unauthorized',
          message: 'Missing or invalid Observation TV token'
        });
      }
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    next();
  };
}

export function summarizeRequestBody(method: string, path: string, body: any): string {
  if (!body || Object.keys(body).length === 0) return '';

  if (path.includes('/init')) {
    return '';
  }

  if (path.includes('/observations')) {
    const toolName = body.tool_name || '?';
    const toolInput = body.tool_input;
    const toolSummary = redactForLog(logger.formatTool(toolName, toolInput));
    return `tool=${toolSummary}`;
  }

  if (path.includes('/summarize')) {
    return 'requesting summary';
  }

  return '';
}
