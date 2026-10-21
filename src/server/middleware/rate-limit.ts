import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { PostgresRateLimitRepository } from '../../storage/postgres/rate-limit.js';
import { PostgresUsageRepository } from '../../storage/postgres/usage.js';
import { logger } from '../../utils/logger.js';

function floorToWindow(nowMs: number, windowSec: number): Date {
  const ms = windowSec * 1000;
  return new Date(Math.floor(nowMs / ms) * ms);
}

function monthStartUtc(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

async function enforceRateLimit(
  repo: PostgresRateLimitRepository,
  opts: { windowSec: number; max: number },
  subject: string,
  res: Response,
  next: NextFunction,
): Promise<Response | void> {
  const start = floorToWindow(Date.now(), opts.windowSec);
  const resetMs = start.getTime() + opts.windowSec * 1000;
  const result = await repo.hit({ subjectId: subject, windowStart: start, limit: opts.max });
  res.setHeader('X-RateLimit-Limit', String(opts.max));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, opts.max - result.count)));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(resetMs / 1000)));
  if (!result.allowed) {
    const retryAfter = Math.max(1, Math.ceil((resetMs - Date.now()) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
      error: 'rate_limited',
      message: `Rate limit exceeded (${opts.max} requests / ${opts.windowSec}s)`,
    });
  }
  return next();
}

export function requireRateLimit(pool: PostgresPool, opts: { windowSec: number; max: number }): RequestHandler {
  const repo = new PostgresRateLimitRepository(pool);
  return async (req: Request, res: Response, next: NextFunction) => {
    const subject = req.authContext?.apiKeyId;
    if (!subject) return next();
    try {
      return await enforceRateLimit(repo, opts, subject, res, next);
    } catch (error) {
      logger.warn('HTTP', 'rate limit check failed; allowing request (fail open)', {
        error: error instanceof Error ? error.message : String(error),
      });
      return next();
    }
  };
}

async function enforceMonthlyQuota(
  repo: PostgresUsageRepository,
  opts: { kind: string; cap: number },
  teamId: string,
  res: Response,
  next: NextFunction,
): Promise<Response | void> {
  const used = await repo.total({ teamId, kind: opts.kind, since: monthStartUtc(new Date()) });
  if (used >= opts.cap) {
    return res.status(402).json({
      error: 'quota_exceeded',
      message: `Monthly ${opts.kind} quota reached (${opts.cap})`,
      used,
      cap: opts.cap,
    });
  }
  return next();
}

export function requireMonthlyQuota(pool: PostgresPool, opts: { kind: string; cap: number }): RequestHandler {
  const repo = new PostgresUsageRepository(pool);
  return async (req: Request, res: Response, next: NextFunction) => {
    const teamId = req.authContext?.teamId;
    if (!teamId) return next();
    try {
      return await enforceMonthlyQuota(repo, opts, teamId, res, next);
    } catch (error) {
      logger.warn('HTTP', 'quota check failed; allowing request (fail open)', {
        error: error instanceof Error ? error.message : String(error),
      });
      return next();
    }
  };
}
