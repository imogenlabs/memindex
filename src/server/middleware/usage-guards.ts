// SPDX-License-Identifier: Apache-2.0
import type { RequestHandler } from 'express';
import type { PostgresPool } from '../../storage/postgres/pool.js';
import { requireMonthlyQuota, requireRateLimit } from './rate-limit.js';
import { meterRequests } from './usage-metering.js';

/** The per-key limit alone, for the viewer: its polling must not use up a team's monthly requests. */
export function serverRateLimit(pool: PostgresPool): RequestHandler[] {
  const ratePerMin = Number(process.env.MEMINDEX_RATE_LIMIT_PER_MIN ?? '0');
  return ratePerMin > 0 ? [requireRateLimit(pool, { windowSec: 60, max: ratePerMin })] : [];
}

/** Admission policy shared by canonical and legacy server routes. */
export function serverUsageGuards(pool: PostgresPool, options: { write?: boolean } = {}): RequestHandler[] {
  const guards = serverRateLimit(pool);
  const monthlyCap = Number(process.env.MEMINDEX_MONTHLY_REQUEST_CAP ?? '0');
  if (monthlyCap > 0) guards.push(requireMonthlyQuota(pool, { kind: 'request', cap: monthlyCap }));
  // Ingestion can spend provider tokens; recall remains available over quota.
  const tokenCap = Number(process.env.MEMINDEX_MONTHLY_TOKEN_CAP ?? '0');
  if (options.write && tokenCap > 0) guards.push(requireMonthlyQuota(pool, { kind: 'tokens', cap: tokenCap }));
  // The request cap reads the `request` rows this writes, so a cap counts them too.
  if (process.env.MEMINDEX_USAGE_METERING === '1' || monthlyCap > 0) guards.push(meterRequests(pool));
  return guards;
}
