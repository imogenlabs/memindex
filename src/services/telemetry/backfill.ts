import { join } from 'path';
import { mkdirSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { PostHog } from 'posthog-node';
import type { Database } from 'bun:sqlite';
import { resolveDataDir } from '../../shared/paths.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { logger } from '../../utils/logger.js';
import {
  resolveTelemetryConsent,
  loadTelemetryConfig,
  getOrCreateInstallId,
} from './consent.js';
import { scrubProperties } from './scrub.js';
import { CHARS_PER_TOKEN_ESTIMATE } from '../context/types.js';
import { calculateObservationTokens, type ObservationTokenFields } from '../context/TokenCalculator.js';
import { streamRows } from '../sqlite/stream-rows.js';
import {
  getTelemetryApiKey,
  getTelemetryHost,
  buildBaseProperties,
  buildPersonSet,
  asMs,
} from './common.js';

const BACKFILL_LAG_MS = 60 * 3_600_000;

export const PROJECT_EPOCH_FLOOR = Date.parse('2024-01-01T00:00:00Z');

const BACKFILL_NAMESPACE = '8a9c2f4e-31b7-5d68-9c4a-f02e6d5b8a17';

const BACKFILL_MARKER_FILENAME = 'backfill.json';

function uuidBytes(uuid: string): Buffer {
  return Buffer.from(uuid.replaceAll('-', ''), 'hex');
}

function formatUuid(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

function uuidV5(name: string, namespace: string): string {
  const bytes = createHash('sha1')
    .update(uuidBytes(namespace))
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16);

  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  return formatUuid(bytes);
}

export const BACKFILL_VERSION = 3;

type ObservationReadRow = ObservationTokenFields & { day: string; text: string | null };

/**
 * Read cost of one observation, counted by the function live capture uses
 * (JavaScript string lengths, not SQLite's). Rows written before the
 * content columns existed (schema v8) only have `text`.
 */
function observationReadTokens(row: ObservationReadRow): number {
  if ([row.title, row.subtitle, row.narrative, row.facts].every((field) => field === null)) {
    return Math.ceil((row.text ?? '').length / CHARS_PER_TOKEN_ESTIMATE);
  }
  return calculateObservationTokens(row);
}

const STAT_TYPE_BUCKETS = new Set(['bugfix', 'discovery', 'decision', 'refactor']);

export function utcDayString(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

export interface DailyRollup {
  day: string;
  counters: Record<string, number>;
}

export interface BackfillEvent {
  event: string;
  properties: Record<string, unknown>;
  timestamp: Date;
  uuid: string;
}

interface BackfillMarker {
  completedAt: string;
  throughDay: string;
  eventCount: number;
  installId: string;
  version: number;
}

function getBackfillMarkerPath(): string {
  return join(resolveDataDir(), BACKFILL_MARKER_FILENAME);
}

function isBackfillComplete(): boolean {
  try {
    const marker = readJsonSafe<Partial<BackfillMarker> | null>(getBackfillMarkerPath(), null);
    if (marker === null) return false;
    const version = typeof marker.version === 'number' ? marker.version : 1;
    return version >= BACKFILL_VERSION;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Backfill marker read failed; treating backfill as complete to avoid duplicate sends', {}, err);
    return true;
  }
}

function writeBackfillMarker(marker: BackfillMarker): void {
  const dataDir = resolveDataDir();
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(getBackfillMarkerPath(), JSON.stringify(marker, null, 2) + '\n');
}

export function collectDailyRollups(
  db: Database,
  lastFullDay: string,
  installDay: string
): DailyRollup[] {
  const byDay = new Map<string, Record<string, number>>();

  const add = (day: string | null | undefined, key: string, value: number): void => {
    if (!day) return;
    let counters = byDay.get(day);
    if (!counters) {
      counters = {};
      byDay.set(day, counters);
    }
    counters[key] = (counters[key] ?? 0) + value;
  };

  const frag = (epochCol: string): { day: string; where: string } => {
    const ms = asMs(epochCol);
    const day = `date((${ms})/1000, 'unixepoch')`;
    return {
      day,
      where: `${ms} >= ?1 AND ${day} >= ?2 AND ${day} <= ?3`,
    };
  };
  const params = [PROJECT_EPOCH_FLOOR, installDay, lastFullDay] as const;

  try {
    const f = frag('created_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, COUNT(*) AS c FROM observations WHERE ${f.where} GROUP BY day`
      )
      .all(...params) as Array<{ day: string; c: number }>;
    for (const row of rows) add(row.day, 'observation_count', row.c);
  } catch {
  }

  const collectObsTypeCounts = (): void => {
    const f = frag('created_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, type, COUNT(*) AS c FROM observations WHERE ${f.where} GROUP BY day, type`
      )
      .all(...params) as Array<{ day: string; type: string | null; c: number }>;
    for (const row of rows) {
      for (const bucket of ['bugfix', 'discovery', 'decision', 'refactor', 'other']) {
        add(row.day, `obs_type_${bucket}`, 0);
      }
      const bucket = row.type && STAT_TYPE_BUCKETS.has(row.type) ? row.type : 'other';
      add(row.day, `obs_type_${bucket}`, row.c);
    }
  };
  try {
    collectObsTypeCounts();
  } catch {
  }

  try {
    const f = frag('created_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, COUNT(*) AS c FROM observations WHERE ${f.where} AND agent_type IS NOT NULL GROUP BY day`
      )
      .all(...params) as Array<{ day: string; c: number }>;
    for (const row of rows) add(row.day, 'subagent_obs_count', row.c);
  } catch {
  }

  try {
    const f = frag('started_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, COUNT(*) AS c FROM sdk_sessions WHERE ${f.where} GROUP BY day`
      )
      .all(...params) as Array<{ day: string; c: number }>;
    for (const row of rows) add(row.day, 'session_count', row.c);
  } catch {
  }

  const collectSessionStatusCounts = (): void => {
    const f = frag('started_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, status, COUNT(*) AS c FROM sdk_sessions WHERE ${f.where} GROUP BY day, status`
      )
      .all(...params) as Array<{ day: string; status: string | null; c: number }>;
    for (const row of rows) {
      if (row.status === 'completed') add(row.day, 'session_completed_count', row.c);
      else if (row.status === 'failed') add(row.day, 'session_failed_count', row.c);
    }
  };
  try {
    collectSessionStatusCounts();
  } catch {
  }

  const collectPlatformCounts = (): void => {
    const f = frag('started_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, platform_source, COUNT(*) AS c FROM sdk_sessions WHERE ${f.where} GROUP BY day, platform_source`
      )
      .all(...params) as Array<{ day: string; platform_source: string | null; c: number }>;
    for (const row of rows) {
      const platform =
        row.platform_source === 'claude' || row.platform_source === 'codex' || row.platform_source === 'gemini'
          ? row.platform_source
          : 'other_platform';
      add(row.day, `sessions_${platform}_count`, row.c);
    }
  };
  try {
    collectPlatformCounts();
  } catch {
  }

  try {
    const f = frag('created_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, COUNT(*) AS c FROM session_summaries WHERE ${f.where} GROUP BY day`
      )
      .all(...params) as Array<{ day: string; c: number }>;
    for (const row of rows) add(row.day, 'summary_count', row.c);
  } catch {
  }

  try {
    const f = frag('created_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, COALESCE(SUM(discovery_tokens), 0) AS total FROM session_summaries WHERE ${f.where} GROUP BY day`
      )
      .all(...params) as Array<{ day: string; total: number }>;
    for (const row of rows) add(row.day, 'discovery_tokens', row.total);
  } catch {
  }

  const collectReadTokenSums = (): void => {
    const f = frag('created_at_epoch');
    const statement = db.prepare(
      `SELECT ${f.day} AS day, title, subtitle, narrative, facts, discovery_tokens, text
         FROM observations WHERE ${f.where}`
    );
    try {
      for (const row of streamRows(statement, ...params) as Iterable<ObservationReadRow>) {
        add(row.day, 'read_tokens', observationReadTokens(row));
      }
    } finally {
      statement.finalize();
    }
  };
  try {
    collectReadTokenSums();
  } catch {
  }

  try {
    const f = frag('created_at_epoch');
    const rows = db
      .query(
        `SELECT ${f.day} AS day, COUNT(*) AS c FROM user_prompts WHERE ${f.where} GROUP BY day`
      )
      .all(...params) as Array<{ day: string; c: number }>;
    for (const row of rows) add(row.day, 'prompt_count', row.c);
  } catch {
  }

  const collectProjectCounts = (): void => {
    const fo = frag('created_at_epoch');
    const fs = frag('started_at_epoch');
    const rows = db
      .query(
        `SELECT day, COUNT(DISTINCT project) AS c FROM (
           SELECT ${fo.day} AS day, project FROM observations WHERE ${fo.where}
           UNION
           SELECT ${fs.day} AS day, project FROM sdk_sessions WHERE ${fs.where}
         ) GROUP BY day`
      )
      .all(...params) as Array<{ day: string; c: number }>;
    for (const row of rows) add(row.day, 'project_count', row.c);
  };
  try {
    collectProjectCounts();
  } catch {
  }

  for (const counters of byDay.values()) {
    if (counters.read_tokens === undefined) continue;
    const discovery = counters.discovery_tokens ?? 0;
    counters.tokens_saved_vs_naive = Math.max(0, discovery - counters.read_tokens);
  }

  return Array.from(byDay.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, counters]) => ({ day, counters }));
}

export function findFirstActivityEpochMs(db: Database): number | null {
  try {
    const ms = asMs('started_at_epoch');
    const row = db
      .query(`SELECT MIN(${ms}) AS epoch FROM sdk_sessions WHERE ${ms} >= ?1`)
      .get(PROJECT_EPOCH_FLOOR) as { epoch: number | null } | null;
    if (row?.epoch) return row.epoch;
  } catch {
  }

  try {
    const ms = asMs('created_at_epoch');
    const row = db
      .query(`SELECT MIN(${ms}) AS epoch FROM observations WHERE ${ms} >= ?1`)
      .get(PROJECT_EPOCH_FLOOR) as { epoch: number | null } | null;
    if (row?.epoch) return row.epoch;
  } catch {
  }

  return null;
}

export function deterministicEventUuid(installId: string, event: string, day: string): string {
  return uuidV5(`${installId}|${event}|${day}`, BACKFILL_NAMESPACE);
}

export function buildBackfillEvents(
  db: Database,
  installId: string,
  nowMs: number
): BackfillEvent[] {
  const lastFullDay = utcDayString(nowMs - BACKFILL_LAG_MS);

  const firstActivityEpochMs = findFirstActivityEpochMs(db);
  if (firstActivityEpochMs === null) return [];

  const installDay = utcDayString(firstActivityEpochMs);
  if (installDay > lastFullDay) return [];

  const events: BackfillEvent[] = [];

  for (const rollup of collectDailyRollups(db, lastFullDay, installDay)) {
    const properties: Record<string, unknown> = scrubProperties({
      ...rollup.counters,
      backfilled: true,
    });
    properties.$process_person_profile = false;
    events.push({
      event: 'historical_activity',
      properties,
      timestamp: new Date(rollup.day + 'T12:00:00Z'),
      uuid: deterministicEventUuid(installId, 'historical_activity', rollup.day),
    });
  }

  const installProps: Record<string, unknown> = scrubProperties({
    ...buildBaseProperties(),
    first_active_date: installDay,
    backfilled: true,
  });
  installProps.$set = buildPersonSet(installProps);
  events.push({
    event: 'install_inferred',
    properties: installProps,
    timestamp: new Date(installDay + 'T12:00:00Z'),
    uuid: deterministicEventUuid(installId, 'install_inferred', 'install'),
  });

  return events;
}

export async function runHistoricalBackfill(db: Database): Promise<void> {
  try {
    await executeHistoricalBackfill(db);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error(
      'SYSTEM',
      'Telemetry historical backfill failed (non-blocking)',
      {},
      err
    );
  }
}

async function executeHistoricalBackfill(db: Database): Promise<void> {
  if (isBackfillComplete()) return;

  if (!resolveTelemetryConsent(process.env, loadTelemetryConfig())) return;

  const nowMs = Date.now();
  const lastFullDay = utcDayString(nowMs - BACKFILL_LAG_MS);
  const installId = getOrCreateInstallId();
  const events = buildBackfillEvents(db, installId, nowMs);

  if (process.env.MEMINDEX_TELEMETRY_DEBUG === '1') {
    const days = events
      .filter(e => e.event === 'historical_activity')
      .map(e => e.timestamp.toISOString().slice(0, 10));
    const dayRange = days.length > 0 ? `${days[0]}..${days[days.length - 1]}` : '(none)';
    process.stderr.write(
      `[telemetry-backfill] dry-run: ${events.length} events, days ${dayRange}, lastFullDay ${lastFullDay}\n`
    );
    for (const e of events) {
      process.stderr.write(
        '[telemetry-backfill] ' +
          JSON.stringify({
            event: e.event,
            timestamp: e.timestamp.toISOString(),
            uuid: e.uuid,
            properties: e.properties,
          }) +
          '\n'
      );
    }
    return;
  }

  if (events.length === 0) {
    writeBackfillMarker({
      completedAt: new Date().toISOString(),
      throughDay: lastFullDay,
      eventCount: 0,
      installId,
      version: BACKFILL_VERSION,
    });
    return;
  }

  const client = new PostHog(getTelemetryApiKey(), {
    host: getTelemetryHost(),
    historicalMigration: true,
    flushAt: 5000,
    maxBatchSize: 5000,
    maxQueueSize: 5000,
    disableGeoip: false,
  });

  const errors: unknown[] = [];
  client.on('error', (err: unknown) => {
    errors.push(err);
  });

  for (const e of events) {
    client.capture({
      distinctId: installId,
      event: e.event,
      properties: e.properties,
      timestamp: e.timestamp,
      uuid: e.uuid,
    });
  }

  await client.shutdown();

  if (errors.length === 0) {
    writeBackfillMarker({
      completedAt: new Date().toISOString(),
      throughDay: lastFullDay,
      eventCount: events.length,
      installId,
      version: BACKFILL_VERSION,
    });
    logger.info('SYSTEM', 'Telemetry historical backfill complete', {
      eventCount: events.length,
      throughDay: lastFullDay,
    });
  } else {
    logger.warn('SYSTEM', 'Telemetry historical backfill delivery errored; will retry on next worker start', {
      eventCount: events.length,
      errorCount: errors.length,
    });
  }
}
