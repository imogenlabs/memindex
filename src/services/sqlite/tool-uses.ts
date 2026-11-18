import { Database } from 'bun:sqlite';
import { createHash } from 'crypto';
import { encodeHashTuple } from '../../shared/hash-tuple.js';
import { logger } from '../../utils/logger.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { isRecursiveMemoryTool } from '../../shared/memory-retrieval-tools.js';
export { isRecursiveMemoryTool } from '../../shared/memory-retrieval-tools.js';

export const MAX_TOOL_PAYLOAD_BYTES = 64 * 1024;

export interface ToolUseRow {
  id: number;
  tool_use_id: string;
  content_session_id: string;
  memory_session_id: string | null;
  session_db_id: number | null;
  project: string;
  platform_source: string;
  tool_name: string;
  tool_input: string | null;
  tool_response: string | null;
  cwd: string | null;
  prompt_number: number | null;
  agent_type: string | null;
  agent_id: string | null;
  observation_id: number | null;
  or_generation_id: string | null;
  or_session_id: string | null;
  content_hash: string | null;
  disposition: ToolUseDisposition | null;
  disposition_at_epoch: number | null;
  created_at: string;
  created_at_epoch: number;
}

/** Metadata disclosed before a caller chooses which raw tool bodies to read. */
export type ToolUseIndexRow = Pick<ToolUseRow,
  'id' | 'tool_use_id' | 'tool_name' | 'project' | 'content_session_id' |
  'memory_session_id' | 'platform_source' | 'agent_id' | 'agent_type' |
  'observation_id' | 'or_generation_id' | 'or_session_id' | 'prompt_number' |
  'created_at' | 'created_at_epoch'> & {
    tool_input_bytes: number;
    tool_response_bytes: number;
  };

export type ToolUseDisposition = 'pending' | 'sent' | 'parked' | 'done';

export interface UpsertToolUseInput {
  toolUseId: string;
  contentSessionId: string;
  sessionDbId?: number | null;
  memorySessionId?: string | null;
  project: string;
  platformSource?: string;
  toolName: string;
  toolInput?: string | null;
  toolResponse?: string | null;
  cwd?: string | null;
  promptNumber?: number | null;
  agentType?: string | null;
  agentId?: string | null;
  orGenerationId?: string | null;
  orSessionId?: string | null;
  createdAtEpoch?: number;
}

export interface ToolUseQueryFilters {
  project?: string;
  contentSessionId?: string;
  memorySessionId?: string;
  sessionDbId?: number;
  toolName?: string | string[];
  agentId?: string;
  platformSource?: string;
  dateStart?: number;
  dateEnd?: number;
  limit?: number;
  offset?: number;
  orderBy?: 'date_desc' | 'date_asc';
}

export function truncatePayload(value: string, maxBytes: number = MAX_TOOL_PAYLOAD_BYTES): string {
  const byteLength = Buffer.byteLength(value, 'utf8');
  if (byteLength <= maxBytes) return value;

  const buf = Buffer.allocUnsafe(maxBytes);
  const end = buf.write(value, 'utf8');
  return `${buf.subarray(0, end).toString('utf8')}…[truncated: ${byteLength} bytes]`;
}

export function computeToolUseContentHash(
  toolName: string,
  toolInput: string | null | undefined,
  toolResponse: string | null | undefined
): string {
  const parts = [toolName || '', toolInput || '', toolResponse || ''];
  const hash = createHash('sha256');
  if (parts.some(part => part.includes('\0'))) hash.update(encodeHashTuple(parts));
  else hash.update(parts[0]).update('\0').update(parts[1]).update('\0').update(parts[2]);
  return hash.digest('hex').slice(0, 16);
}

export function createToolUsesSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS tool_uses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_use_id TEXT NOT NULL,
      content_session_id TEXT NOT NULL,
      memory_session_id TEXT,
      session_db_id INTEGER,
      project TEXT NOT NULL,
      platform_source TEXT NOT NULL DEFAULT '${DEFAULT_PLATFORM_SOURCE}',
      tool_name TEXT NOT NULL,
      tool_input TEXT,
      tool_response TEXT,
      cwd TEXT,
      prompt_number INTEGER,
      agent_type TEXT,
      agent_id TEXT,
      observation_id INTEGER,
      or_generation_id TEXT,
      or_session_id TEXT,
      content_hash TEXT,
      created_at TEXT NOT NULL,
      created_at_epoch INTEGER NOT NULL,
      UNIQUE(platform_source, content_session_id, tool_use_id)
    )
  `);

  // v71: host IDs are only unique within a platform, as sdk_sessions and the
  // committed-result marker already reflect. Rebuild the old inline UNIQUE
  // constraint while preserving every stored column, rowid and derived index.
  db.transaction(() => {
    const schema = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_uses'")
      .get() as { sql: string };
    const oldIdentity = /UNIQUE\s*\(\s*content_session_id\s*,\s*tool_use_id\s*\)/i;
    if (!oldIdentity.test(schema.sql)) return;
    const dependents = db.query(`SELECT sql FROM sqlite_master
      WHERE tbl_name = 'tool_uses' AND type IN ('index', 'trigger') AND sql IS NOT NULL`)
      .all() as Array<{ sql: string }>;
    const sequence = db.query("SELECT seq FROM sqlite_sequence WHERE name = 'tool_uses'")
      .get() as { seq: number } | null;
    db.run(schema.sql
      .replace(/^CREATE TABLE\s+(?:"tool_uses"|tool_uses)\s*\(/i, 'CREATE TABLE tool_uses_platform_new (')
      .replace(oldIdentity, 'UNIQUE(platform_source, content_session_id, tool_use_id)'));
    db.run('INSERT INTO tool_uses_platform_new SELECT * FROM tool_uses');
    db.run('DROP TABLE tool_uses');
    db.run('ALTER TABLE tool_uses_platform_new RENAME TO tool_uses');
    // The external-content FTS table still holds exactly these same rowids.
    // Restore its triggers without replaying inserts or deleting its documents.
    for (const dependent of dependents) db.run(dependent.sql);
    if (sequence) db.run("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'tool_uses'", [sequence.seq]);
  }).immediate();

  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_project ON tool_uses(project)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_project_nocase_created ON tool_uses(project COLLATE NOCASE, created_at_epoch DESC, id DESC)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_memory_session ON tool_uses(memory_session_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_content_session ON tool_uses(content_session_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_session_db_id ON tool_uses(session_db_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_tool_name ON tool_uses(tool_name)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_created_at_epoch ON tool_uses(created_at_epoch)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_observation_id ON tool_uses(observation_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_or_generation_id ON tool_uses(or_generation_id)');
}

export function ensureToolUseDispositionColumns(db: Database): void {
  const columns = new Set((db.query('PRAGMA table_info(tool_uses)').all() as Array<{ name: string }>).map(column => column.name));
  if (!columns.has('disposition')) db.run('ALTER TABLE tool_uses ADD COLUMN disposition TEXT');
  if (!columns.has('disposition_at_epoch')) db.run('ALTER TABLE tool_uses ADD COLUMN disposition_at_epoch INTEGER');
  db.run('CREATE INDEX IF NOT EXISTS idx_tool_uses_pending_replay ON tool_uses(disposition, session_db_id) WHERE disposition = \'pending\'');
}

export function setToolUseDisposition(
  db: Database,
  params: {
    contentSessionId: string;
    platformSource?: string;
    toolUseIds: readonly string[];
    to: ToolUseDisposition;
    from: ReadonlyArray<ToolUseDisposition | null>;
    atEpoch?: number;
  }
): number {
  const ids = params.toolUseIds.filter(id => typeof id === 'string' && id.length > 0);
  if (ids.length === 0 || params.from.length === 0) return 0;
  const fromValues = params.from.filter((value): value is ToolUseDisposition => value !== null);
  const fromClauses = [
    ...(params.from.includes(null) ? ['disposition IS NULL'] : []),
    ...(fromValues.length > 0 ? [`disposition IN (${fromValues.map(() => '?').join(',')})`] : []),
  ].join(' OR ');
  const result = db.prepare(`
    UPDATE tool_uses
    SET disposition = ?, disposition_at_epoch = ?
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${ids.map(() => '?').join(',')})
      AND (${fromClauses})
      AND (disposition IS NULL OR disposition != 'done')
  `).run(params.to, params.atEpoch ?? Date.now(), params.contentSessionId, normalizePlatformSource(params.platformSource), ...ids, ...fromValues);
  return Number(result.changes ?? 0);
}

export interface PendingToolUseSession {
  session_db_id: number;
  content_session_id: string;
  pending_count: number;
}

export function findSessionsWithPendingToolUses(db: Database, limit: number): PendingToolUseSession[] {
  return db.prepare(`
    SELECT session_db_id, content_session_id, COUNT(*) AS pending_count
    FROM tool_uses
    WHERE disposition = 'pending' AND session_db_id IS NOT NULL
    GROUP BY session_db_id, content_session_id
    ORDER BY MIN(created_at_epoch) ASC, session_db_id ASC
    LIMIT ?
  `).all(Math.max(1, Math.floor(limit))) as PendingToolUseSession[];
}

export function getPendingToolUses(db: Database, contentSessionId: string, sessionDbId?: number): ToolUseRow[] {
  return db.prepare(`
    SELECT * FROM tool_uses
    WHERE content_session_id = ? AND disposition = 'pending'
      AND (? IS NULL OR session_db_id = ?)
    ORDER BY created_at_epoch ASC, id ASC
  `).all(contentSessionId, sessionDbId ?? null, sessionDbId ?? null) as ToolUseRow[];
}

export function upsertToolUse(db: Database, input: UpsertToolUseInput): number | null {
  if (!input.toolUseId || !input.contentSessionId || !input.toolName) return null;
  if (isRecursiveMemoryTool(input.toolName)) return null;

  const createdAtEpoch = input.createdAtEpoch ?? Date.now();
  const createdAt = new Date(createdAtEpoch).toISOString();
  const contentHash = computeToolUseContentHash(input.toolName, input.toolInput, input.toolResponse);

  const toolInput = input.toolInput != null ? truncatePayload(input.toolInput) : null;
  const toolResponse = input.toolResponse != null ? truncatePayload(input.toolResponse) : null;

  const row = db.prepare(`
    INSERT INTO tool_uses (
      tool_use_id, content_session_id, memory_session_id, session_db_id, project,
      platform_source, tool_name, tool_input, tool_response, cwd, prompt_number,
      agent_type, agent_id, or_generation_id, or_session_id, content_hash,
      created_at, created_at_epoch
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(platform_source, content_session_id, tool_use_id) DO UPDATE SET
      memory_session_id = CASE WHEN tool_uses.observation_id IS NULL
        THEN COALESCE(excluded.memory_session_id, tool_uses.memory_session_id)
        ELSE tool_uses.memory_session_id END,
      session_db_id     = COALESCE(excluded.session_db_id, tool_uses.session_db_id),
      project           = CASE WHEN excluded.project != '' THEN excluded.project ELSE tool_uses.project END,
      platform_source   = excluded.platform_source,
      tool_input        = COALESCE(excluded.tool_input, tool_uses.tool_input),
      tool_response     = COALESCE(excluded.tool_response, tool_uses.tool_response),
      cwd               = COALESCE(excluded.cwd, tool_uses.cwd),
      prompt_number     = COALESCE(excluded.prompt_number, tool_uses.prompt_number),
      agent_type        = COALESCE(excluded.agent_type, tool_uses.agent_type),
      agent_id          = COALESCE(excluded.agent_id, tool_uses.agent_id),
      or_generation_id  = COALESCE(excluded.or_generation_id, tool_uses.or_generation_id),
      or_session_id     = COALESCE(excluded.or_session_id, tool_uses.or_session_id),
      content_hash      = excluded.content_hash
    RETURNING id
  `).all(
    input.toolUseId,
    input.contentSessionId,
    input.memorySessionId ?? null,
    input.sessionDbId ?? null,
    input.project ?? '',
    normalizePlatformSource(input.platformSource),
    input.toolName,
    toolInput,
    toolResponse,
    input.cwd ?? null,
    input.promptNumber ?? null,
    input.agentType ?? null,
    input.agentId ?? null,
    input.orGenerationId ?? null,
    input.orSessionId ?? null,
    contentHash,
    createdAt,
    createdAtEpoch
  )[0] as { id: number } | undefined;

  return row ? row.id : null;
}

export function linkToolUsesToObservation(
  db: Database,
  params: {
    contentSessionId: string;
    platformSource?: string;
    toolUseIds: string[];
    observationId: number;
    memorySessionId?: string | null;
  }
): number {
  const ids = params.toolUseIds.filter(id => typeof id === 'string' && id.length > 0);
  if (ids.length === 0) return 0;

  const placeholders = ids.map(() => '?').join(',');
  const result = db.prepare(`
    UPDATE tool_uses
    SET observation_id = COALESCE(observation_id, ?),
        memory_session_id = CASE WHEN observation_id IS NULL
          THEN COALESCE(?, memory_session_id)
          ELSE COALESCE(memory_session_id, ?)
        END
    WHERE content_session_id = ?
      AND platform_source = ?
      AND tool_use_id IN (${placeholders})
      AND (observation_id IS NULL OR observation_id = ?)
  `).run(
    params.observationId,
    params.memorySessionId ?? null,
    params.memorySessionId ?? null,
    params.contentSessionId,
    normalizePlatformSource(params.platformSource),
    ...ids,
    params.observationId
  );

  return Number(result.changes ?? 0);
}

function mapPlatformFilter(platformSource: string | undefined): { clause: string; param: string } | null {
  if (!platformSource) return null;
  return {
    clause: `COALESCE(NULLIF(platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?`,
    param: normalizePlatformSource(platformSource),
  };
}

// Bound raw payload rows even when one opaque tool id appears in many sessions.
export const TOOL_USES_BATCH_DEFAULT_ROWS = 100;

export function getToolUsesByIds(
  db: Database,
  ids: Array<number | string>,
  options: { limit?: number; project?: string; platformSource?: string; contentSessionId?: string } = {}
): ToolUseRow[] {
  const numericIds: number[] = [];
  const stringIds: string[] = [];
  for (const id of ids) {
    if (typeof id === 'number' && Number.isInteger(id)) {
      numericIds.push(id);
      continue;
    }
    if (typeof id === 'string' && id.trim().length > 0) {
      const asNumber = Number(id);
      if (Number.isInteger(asNumber) && String(asNumber) === id.trim()) numericIds.push(asNumber);
      stringIds.push(id.trim());
    }
  }

  if (numericIds.length === 0 && stringIds.length === 0) return [];

  const idClauses: string[] = [];
  const params: Array<string | number> = [];
  if (numericIds.length > 0) {
    idClauses.push(`id IN (${numericIds.map(() => '?').join(',')})`);
    params.push(...numericIds);
  }
  if (stringIds.length > 0) {
    idClauses.push(`tool_use_id IN (${stringIds.map(() => '?').join(',')})`);
    params.push(...stringIds);
  }

  const conditions = [`(${idClauses.join(' OR ')})`];

  if (options.project) {
    conditions.push('project COLLATE NOCASE = ?');
    params.push(options.project);
  }
  if (options.contentSessionId) {
    conditions.push('content_session_id = ?');
    params.push(options.contentSessionId);
  }
  const platform = mapPlatformFilter(options.platformSource);
  if (platform) {
    conditions.push(platform.clause);
    params.push(platform.param);
  }

  const rowLimit = options.limit && options.limit > 0 ? Math.floor(options.limit) : TOOL_USES_BATCH_DEFAULT_ROWS;

  return db.prepare(`
    SELECT * FROM tool_uses
    WHERE ${conditions.join(' AND ')}
    ORDER BY created_at_epoch DESC
    LIMIT ${rowLimit}
  `).all(...params) as ToolUseRow[];
}

/** Bounded full-row listing for callers that explicitly need stored bodies. */
export function queryToolUses(db: Database, filters: ToolUseQueryFilters = {}): ToolUseRow[] {
  return queryToolUseRows(db, filters, '*') as ToolUseRow[];
}

/**
 * Keep raw payloads inside SQLite for the progressive-disclosure index. Count
 * BLOB bytes, not TEXT characters, so Unicode and embedded NULs agree with
 * the sizes an explicit body fetch returns.
 */
export function queryToolUseIndex(db: Database, filters: ToolUseQueryFilters = {}): ToolUseIndexRow[] {
  return queryToolUseRows(db, filters, `
    id, tool_use_id, tool_name, project, content_session_id, memory_session_id,
    platform_source, agent_id, agent_type, observation_id, or_generation_id,
    or_session_id, prompt_number, created_at, created_at_epoch,
    COALESCE(length(CAST(tool_input AS BLOB)), 0) AS tool_input_bytes,
    COALESCE(length(CAST(tool_response AS BLOB)), 0) AS tool_response_bytes
  `) as ToolUseIndexRow[];
}

function queryToolUseRows(db: Database, filters: ToolUseQueryFilters, projection: string): unknown[] {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters.project) {
    conditions.push('project COLLATE NOCASE = ?');
    params.push(filters.project);
  }
  if (filters.contentSessionId) {
    conditions.push('content_session_id = ?');
    params.push(filters.contentSessionId);
  }
  if (filters.memorySessionId) {
    conditions.push('memory_session_id = ?');
    params.push(filters.memorySessionId);
  }
  if (typeof filters.sessionDbId === 'number') {
    conditions.push('session_db_id = ?');
    params.push(filters.sessionDbId);
  }
  if (filters.toolName) {
    const names = Array.isArray(filters.toolName) ? filters.toolName : [filters.toolName];
    if (names.length > 0) {
      conditions.push(`tool_name IN (${names.map(() => '?').join(',')})`);
      params.push(...names);
    }
  }
  if (filters.agentId) {
    conditions.push('agent_id = ?');
    params.push(filters.agentId);
  }
  const platform = mapPlatformFilter(filters.platformSource);
  if (platform) {
    conditions.push(platform.clause);
    params.push(platform.param);
  }
  if (typeof filters.dateStart === 'number') {
    conditions.push('created_at_epoch >= ?');
    params.push(filters.dateStart);
  }
  if (typeof filters.dateEnd === 'number') {
    conditions.push('created_at_epoch <= ?');
    params.push(filters.dateEnd);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const order = filters.orderBy === 'date_asc' ? 'ASC' : 'DESC';
  const limit = Math.min(Math.max(Math.floor(filters.limit ?? 50), 1), 500);
  const offset = Math.max(Math.floor(filters.offset ?? 0), 0);

  return db.prepare(`
    SELECT ${projection} FROM tool_uses
    ${whereClause}
    ORDER BY created_at_epoch ${order}, id ${order}
    LIMIT ${limit} OFFSET ${offset}
  `).all(...params);
}

export function countToolUses(
  db: Database,
  filters: ToolUseQueryFilters = {}
): Array<{ tool_name: string; uses: number }> {
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters.project) {
    conditions.push('project COLLATE NOCASE = ?');
    params.push(filters.project);
  }
  if (filters.contentSessionId) {
    conditions.push('content_session_id = ?');
    params.push(filters.contentSessionId);
  }
  if (filters.agentId) {
    conditions.push('agent_id = ?');
    params.push(filters.agentId);
  }
  if (typeof filters.dateStart === 'number') {
    conditions.push('created_at_epoch >= ?');
    params.push(filters.dateStart);
  }
  if (typeof filters.dateEnd === 'number') {
    conditions.push('created_at_epoch <= ?');
    params.push(filters.dateEnd);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  return db.prepare(`
    SELECT tool_name, COUNT(DISTINCT tool_use_id) AS uses
    FROM tool_uses
    ${whereClause}
    GROUP BY tool_name
    ORDER BY uses DESC, tool_name ASC
  `).all(...params) as Array<{ tool_name: string; uses: number }>;
}

export function toolUsesTableExists(db: Database): boolean {
  const row = db
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name='tool_uses'")
    .get() as { name: string } | null;
  if (!row) {
    logger.debug('DB', 'tool_uses table not present');
    return false;
  }
  return true;
}

export { parseRetentionDays as resolveToolUsesRetentionDays } from '../../shared/retention-days.js';

export function purgeLinkedToolUses(db: Database, retentionDays: number, nowEpoch: number = Date.now()): number {
  if (!Number.isSafeInteger(retentionDays) || retentionDays <= 0) return 0;
  try {
    if (!toolUsesTableExists(db)) return 0;
    const cutoffEpoch = nowEpoch - retentionDays * 24 * 60 * 60 * 1000;
    const { changes } = db
      .prepare(
        `DELETE FROM tool_uses
          WHERE observation_id IS NOT NULL
            AND created_at_epoch < ?
            AND EXISTS (SELECT 1 FROM observations WHERE observations.id = tool_uses.observation_id)`
      )
      .run(cutoffEpoch);
    if (changes > 0) {
      logger.info('DB', 'Purged tool_uses rows past retention that are already linked to an observation', {
        rows: changes,
        retentionDays,
      });
    }
    return changes;
  } catch (error) {
    logger.debug('DB', 'tool_uses retention purge skipped', {},
      error instanceof Error ? error : new Error(String(error)));
    return 0;
  }
}
