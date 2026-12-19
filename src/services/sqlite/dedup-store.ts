import { createHash } from 'crypto';
import { encodeHashTuple } from '../../shared/hash-tuple.js';
import type { Database } from 'bun:sqlite';
import { streamRows } from './stream-rows.js';
import { asMs, MILLIS_EPOCH_FLOOR } from '../telemetry/common.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { exactTitleIdentity, exactTitleMatch, tokenizeWs } from '../dedup/normalize.js';
import { buildIdfFn, idf } from '../dedup/idf.js';
import { classifyPair, type ClassifyThresholds } from '../dedup/nearDuplicate.js';
import { logger } from '../../utils/logger.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { isSubagentEvent } from '../../shared/subagent-predicate.js';

export const DEDUP_CANDIDATE_STATUSES = ['pending', 'merged', 'distinct', 'dismissed'] as const;
export type DedupCandidateStatus = typeof DEDUP_CANDIDATE_STATUSES[number];

export const DEDUP_CANDIDATE_VERDICTS = ['distinct', 'dismissed'] as const;
export type DedupCandidateVerdict = typeof DEDUP_CANDIDATE_VERDICTS[number];

export interface DedupRuntimeConfig {
  cosineThreshold: number;
  idfVetoDf: number;
  minSharedTokens: number;
  maxScan: number;
  maxBackfillRows: number;
}

export function computeTitleNormKey(
  project: string,
  platformSource: string | null | undefined,
  title: string | null | undefined,
  fromSubagent: boolean = false,
): string | null {
  const norm = exactTitleIdentity(title);
  if (norm === '') return null;
  const platform = normalizePlatformSource(platformSource);
  const agentScope = fromSubagent ? 'subagent' : 'main';
  return createHash('sha256').update(encodeHashTuple([project, platform, agentScope, norm])).digest('hex').slice(0, 32);
}

/** Rebuild device-local title identity after changing an observation's project. */
export function refreshTitleNormKeys(db: Database, ids: number[]): void {
  if (ids.length === 0) return;
  const columns = db.prepare('PRAGMA table_info(observations)').all() as Array<{ name: string }>;
  if (!columns.some(column => column.name === 'title_norm_key')) return;
  const rows = db.prepare(`SELECT o.id, o.project, o.title, o.agent_id, o.agent_type,
    (SELECT s.platform_source FROM sdk_sessions s WHERE s.memory_session_id = o.memory_session_id LIMIT 1) AS platform_source
    FROM observations o WHERE o.id IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify(ids)) as Array<{ id: number; project: string; title: string | null;
    agent_id: string | null; agent_type: string | null; platform_source: string | null }>;
  const update = db.prepare('UPDATE observations SET title_norm_key = ? WHERE id = ?');
  for (const row of rows) {
    update.run(computeTitleNormKey(row.project, row.platform_source, row.title,
      isSubagentEvent(row.agent_id, row.agent_type)), row.id);
  }
}

export function findTier0Canonical(
  db: Database,
  project: string,
  normKey: string | null,
  title?: string | null
): { id: number; occurrence_count: number; created_at_epoch: number } | null {
  if (normKey === null) return null;
  const statement = db.prepare(
    'SELECT id, occurrence_count, created_at_epoch, title FROM observations ' +
    'WHERE project = ? AND title_norm_key = ? ' +
    // A legacy seconds row is about a thousand times smaller than any millisecond row, so a raw
    // ASC would file a 2025 row as older than a 2023 one and hand every later duplicate to it.
    // The index narrows to this project and title key first, so ordering the instant costs nothing.
    `ORDER BY ${asMs('created_at_epoch')} ASC, id ASC`
  );
  try {
    for (const value of streamRows(statement, project, normKey)) {
      const row = value as { id: number; occurrence_count: number; created_at_epoch: number; title: string | null };
      if (title === undefined || exactTitleMatch(title, row.title)) return row;
    }
    return null;
  } finally { statement.finalize(); }
}

export function bumpTokenDf(db: Database, project: string, title: string | null | undefined): void {
  const tokens = [...new Set(tokenizeWs(title))];
  const dfStmt = db.prepare(
    'INSERT INTO token_df (project, token, df) VALUES (?, ?, 1) ' +
    'ON CONFLICT(project, token) DO UPDATE SET df = df + 1'
  );
  for (const t of tokens) dfStmt.run(project, t);
  db.prepare(
    'INSERT INTO dedup_meta (project, doc_count) VALUES (?, 1) ' +
    'ON CONFLICT(project) DO UPDATE SET doc_count = doc_count + 1'
  ).run(project);
}

function vetoThetaFor(idfVetoDf: number, docCount: number): number {
  return idf(idfVetoDf + 1, docCount);
}

export function getProjectDocCount(db: Database, project: string): number {
  const row = db.prepare('SELECT doc_count FROM dedup_meta WHERE project = ?').get(project) as { doc_count: number } | undefined;
  return row?.doc_count ?? 0;
}

export function buildProjectIdf(db: Database, project: string, tokens?: Iterable<string>): { idfFn: (t: string) => number; docCount: number } {
  const docCount = getProjectDocCount(db, project);
  const dfRows = (tokens === undefined
    ? db.prepare('SELECT token, df FROM token_df WHERE project = ?').all(project)
    : db.prepare('SELECT token, df FROM token_df WHERE project = ? AND token IN (SELECT value FROM json_each(?))')
      .all(project, JSON.stringify([...new Set(tokens)]))) as { token: string; df: number }[];
  const dfMap = new Map<string, number>(dfRows.map(r => [r.token, r.df]));
  return { idfFn: buildIdfFn((token: string) => dfMap.get(token) ?? 0, docCount), docCount };
}

function candidateInsert(db: Database) {
  return db.prepare(
    'INSERT OR IGNORE INTO observation_dedup_candidates ' +
    '(observation_id, duplicate_of_id, project, method, score, status, created_at, created_at_epoch) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
}

export function isFuzzyReady(db: Database, project: string, minDocs: number): boolean {
  return getProjectDocCount(db, project) >= minDocs;
}

export function backfillProjectDedup(db: Database, project: string, maxRows: number = Number.POSITIVE_INFINITY): number {
  // Reserve the writer before reading the snapshot. A live observer can update
  // both observations and token_df; a snapshot taken outside this transaction
  // would overwrite that writer's increments with an older model.
  return db.transaction(() => {
    const total = (db.prepare('SELECT COUNT(*) c FROM observations WHERE project = ?').get(project) as { c: number }).c;
    if (total > maxRows) {
      logger.warn('DEDUP', `Skipping dedup backfill for project ${project}: ${total} rows exceeds cap ${maxRows} (MEMINDEX_DEDUP_MAX_BACKFILL_ROWS)`);
      return 0;
    }
    // NOTE: dedup_meta.deleted_since_rebuild / last_rebuild_doc_count are reset here and are
    // RESERVED for a future delete-hook-driven auto-rebuild; today the scan always does a full
    // rebuild, so nothing increments deleted_since_rebuild (no runtime observation-delete path).
    const rows = db.prepare(
      'SELECT o.id, o.title, o.agent_id, o.agent_type, s.platform_source FROM observations o ' +
      'LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.project = ?'
    ).all(project) as {
      id: number;
      title: string | null;
      agent_id: string | null;
      agent_type: string | null;
      platform_source: string | null;
    }[];
    const updKey = db.prepare('UPDATE observations SET title_norm_key = ? WHERE id = ?');
    const insDf = db.prepare('INSERT INTO token_df (project, token, df) VALUES (?, ?, ?)');
    const dfMap = new Map<string, number>();
    for (const r of rows) {
      updKey.run(computeTitleNormKey(project, r.platform_source, r.title, isSubagentEvent(r.agent_id, r.agent_type)), r.id);
      for (const t of new Set(tokenizeWs(r.title))) dfMap.set(t, (dfMap.get(t) ?? 0) + 1);
    }
    db.prepare('DELETE FROM token_df WHERE project = ?').run(project);
    for (const [t, df] of dfMap) insDf.run(project, t, df);
    db.prepare(
      'INSERT INTO dedup_meta (project, doc_count, last_rebuild_doc_count, deleted_since_rebuild) VALUES (?, ?, ?, 0) ' +
      'ON CONFLICT(project) DO UPDATE SET doc_count = excluded.doc_count, last_rebuild_doc_count = excluded.last_rebuild_doc_count, deleted_since_rebuild = 0'
    ).run(project, rows.length, rows.length);
    return rows.length;
  }).immediate();
}


export function sweepProjectCandidates(db: Database, project: string, cfg: DedupRuntimeConfig): number {
  const cap = Math.trunc(cfg.maxBackfillRows);
  const rowLimit = Number.isSafeInteger(cap) && cap < Number.MAX_SAFE_INTEGER ? Math.max(0, cap) + 1 : -1;
  const rows = db.prepare(
    'SELECT id, title FROM observations WHERE project = ? AND title IS NOT NULL ORDER BY id ASC LIMIT ?'
  ).all(project, rowLimit) as { id: number; title: string }[];
  if (rows.length < 2) return 0;
  if (rows.length > cfg.maxBackfillRows) {
    logger.warn('DEDUP', `Skipping dedup sweep for project ${project}: more than ${cfg.maxBackfillRows} rows`);
    return 0;
  }
  const { idfFn, docCount } = buildProjectIdf(db, project);
  const thresholds: ClassifyThresholds = {
    cosineThreshold: cfg.cosineThreshold,
    vetoThetaIdf: vetoThetaFor(cfg.idfVetoDf, docCount),
    minSharedTokens: cfg.minSharedTokens,
  };
  const tokensPerRow = rows.map(r => new Set(tokenizeWs(r.title)));
  const df = new Map<string, number>();
  for (const set of tokensPerRow) for (const t of set) df.set(t, (df.get(t) ?? 0) + 1);
  const maxPostingDf = Math.max(2, Math.ceil(Math.sqrt(rows.length)) * 4);
  const postings = new Map<string, number[]>();
  tokensPerRow.forEach((set, i) => {
    for (const t of set) {
      const d = df.get(t)!;
      if (d < 2 || d > maxPostingDf) continue;
      let list = postings.get(t);
      if (!list) { list = []; postings.set(t, list); }
      list.push(i);
    }
  });
  const ins = candidateInsert(db);
  const nowIso = new Date().toISOString();
  const nowEpoch = Date.now();
  let count = 0;
  // Bound the working pair counts to one title, rather than retaining every
  // pair in the corpus until classification begins. Posting lists remain
  // sorted by row index, so only later rows can produce a new pair.
  const shared = new Map<number, number>();
  for (let i = 0; i < rows.length; i++) {
    shared.clear();
    for (const token of tokensPerRow[i]) {
      const ids = postings.get(token);
      if (!ids) continue;
      for (const j of ids) {
        if (j > i) shared.set(j, (shared.get(j) ?? 0) + 1);
      }
    }
    for (const [j, sh] of shared) {
      if (sh < cfg.minSharedTokens) continue;
      const c = classifyPair(rows[i].title, rows[j].title, idfFn, thresholds);
      if (c.tier === 'candidate') {
        // Count only rows actually persisted — INSERT OR IGNORE returns changes=0 on a
        // UNIQUE conflict (already-flagged pair), so re-runs report 0, not a phantom count.
        count += ins.run(rows[j].id, rows[i].id, project, c.method, c.score, 'pending', nowIso, nowEpoch).changes;
      }
    }
  }
  return count;
}

export function runDedupScan(db: Database, cfg: DedupRuntimeConfig): { project: string; docs: number; candidates: number }[] {
  const projects = (db.prepare('SELECT DISTINCT project FROM observations').all() as { project: string }[]).map(r => r.project);
  return projects.map(project => {
    const docs = backfillProjectDedup(db, project, cfg.maxBackfillRows);
    const candidates = sweepProjectCandidates(db, project, cfg);
    return { project, docs, candidates };
  });
}

export function recordTier1Candidates(
  db: Database,
  project: string,
  newObsId: number,
  title: string | null | undefined,
  cfg: DedupRuntimeConfig
): number {
  if (!title) return 0;
  // One raw DESC window pushes the newest legacy rows past the limit — a seconds value is about a
  // thousand times smaller than every millisecond one — so read each unit through its own index
  // seek and keep the newest `maxScan` of the union.
  const window = (range: '<' | '>=') => db.prepare(
    'SELECT id, title, created_at_epoch FROM observations ' +
    'WHERE project = ? AND id != ? AND title IS NOT NULL ' +
    `AND created_at_epoch ${range} ${MILLIS_EPOCH_FLOOR} ` +
    'ORDER BY created_at_epoch DESC, id DESC LIMIT ?'
  ).all(project, newObsId, cfg.maxScan) as { id: number; title: string; created_at_epoch: number }[];
  const recent = window('>=');
  const legacy = window('<');
  const rows = [...recent, ...legacy]
    .sort((a, b) => epochMs(b.created_at_epoch) - epochMs(a.created_at_epoch) || b.id - a.id)
    .slice(0, cfg.maxScan);
  if (rows.length === 0) return 0;
  const tokens = new Set(tokenizeWs(title));
  for (const row of rows) for (const token of tokenizeWs(row.title)) tokens.add(token);
  const { idfFn, docCount } = buildProjectIdf(db, project, tokens);
  const thresholds: ClassifyThresholds = {
    cosineThreshold: cfg.cosineThreshold,
    vetoThetaIdf: vetoThetaFor(cfg.idfVetoDf, docCount),
    minSharedTokens: cfg.minSharedTokens,
  };
  if (rows.length === cfg.maxScan) {
    logger.debug('DEDUP', `Tier-1 scan hit MAX_SCAN=${cfg.maxScan} for project ${project}; older rows covered by dedup-scan`);
  }
  const ins = candidateInsert(db);
  const nowIso = new Date().toISOString();
  const nowEpoch = Date.now();
  let count = 0;
  for (const r of rows) {
    const c = classifyPair(title, r.title, idfFn, thresholds);
    if (c.tier === 'candidate') {
      count += ins.run(newObsId, r.id, project, c.method, c.score, 'pending', nowIso, nowEpoch).changes;
    }
  }
  return count;
}
