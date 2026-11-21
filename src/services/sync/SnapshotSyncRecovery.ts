import type { Database } from 'bun:sqlite';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { removeTree } from '../../shared/safe-remove.js';
import { logger } from '../../utils/logger.js';
import { snapshotSyncRecoveryDevice } from '../sqlite/connection.js';
import { applySessionDeletion, isSessionDeleted, type SessionDeletion } from '../sqlite/deleted-sessions.js';
import { assertCanonicalDecimal, canonicalDecimalToSafeInteger, compareCanonicalDecimals, incrementCanonicalDecimal, stableDocumentId, validateCanonicalMutation, type CanonicalMutation } from './CanonicalContent.js';
import { SyncApply, type SyncOp } from './SyncApply.js';
import { decodeChanges } from './SyncClient.js';

const TABLES = { observation: 'observations', summary: 'session_summaries', prompt: 'user_prompts' } as const;

interface ProjectionContent extends Record<string, unknown> {
  id: number;
  origin_device_id: string | null;
  origin_local_id: string | null;
  sync_rev: string;
}
interface ProjectionHead {
  entity_id: string;
  kind: keyof typeof TABLES;
  origin_device_id: string;
  origin_local_id: string;
  entity_rev: string;
  operation_sha256: string;
  deleted: number;
  updated_at_epoch: number;
}
interface ProjectionSession {
  memory_session_id: string | null;
  content_session_id: string;
  platform_source: string;
  project: string;
  custom_title: string | null;
}

/** Kept inside the replacement database so publication and the write barrier agree. */
export function markSnapshotSyncRecovery(db: Database, deviceId: string): void {
  db.transaction(() => {
    db.exec('CREATE TABLE IF NOT EXISTS snapshot_sync_recovery (id INTEGER PRIMARY KEY CHECK (id = 1), device_id TEXT NOT NULL)');
    db.query('INSERT OR REPLACE INTO snapshot_sync_recovery (id, device_id) VALUES (1, ?)').run(deviceId);
  })();
}

/**
 * The worker holds its database lifetime lock and has not exposed any writers.
 * Scan a fixed log prefix to reserve all previously published native IDs, then
 * replay it into an empty temporary store. Merge the final projection in one
 * transaction: historical mutations must never run against newer snapshot rows.
 * Native rows return at their original IDs and retain native ownership.
 * A failed or interrupted pass leaves the barrier in place for the next start.
 */
export async function recoverSnapshotSync(
  db: Database,
  settings: SettingsDefaults,
  deviceId: string,
): Promise<void> {
  const expectedDevice = snapshotSyncRecoveryDevice(db);
  if (expectedDevice === null) return;
  if (!settings.MEMINDEX_CLOUD_SYNC_TOKEN || !settings.MEMINDEX_CLOUD_SYNC_USER_ID || !settings.MEMINDEX_CLOUD_SYNC_HUB_URL.trim() || !deviceId) {
    throw new Error('Snapshot recovery needs cloud sync credentials. Sign in to the same cloud account and start MemIndex again.');
  }
  if (expectedDevice && expectedDevice !== deviceId) {
    throw new Error('Snapshot recovery needs the original cloud sync device identity. Restore its settings before starting MemIndex.');
  }

  logger.info('CLOUD_SYNC', 'Recovering cloud history after snapshot restore');

  const hubUrl = settings.MEMINDEX_CLOUD_SYNC_HUB_URL.trim().replace(/\/+$/, '');
  let epoch: string | undefined;
  let head: string | undefined;
  async function scan(visit: (ops: SyncOp[]) => void): Promise<void> {
    let cursor = '0';
    for (;;) {
      const response = await fetch(`${hubUrl}/v1/sync/changes?since=${cursor}&limit=500`, {
        headers: {
          Authorization: `Bearer ${settings.MEMINDEX_CLOUD_SYNC_TOKEN}`,
          'X-User-Id': settings.MEMINDEX_CLOUD_SYNC_USER_ID,
          'X-Device-Id': deviceId,
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`Snapshot cloud recovery failed (${response.status}). Start MemIndex again when cloud sync is available.`);
      const page = await response.json() as { protocol_version: number; epoch: string; head_seq: string; more: boolean; ops: unknown[] };
      if (page?.protocol_version !== 2 || !Array.isArray(page.ops) || typeof page.more !== 'boolean') {
        throw new Error('Snapshot cloud recovery received an invalid changes page.');
      }
      const pageEpoch = assertCanonicalDecimal(page.epoch);
      const pageHead = assertCanonicalDecimal(page.head_seq);
      epoch ??= pageEpoch;
      head ??= pageHead;
      if (pageEpoch !== epoch || compareCanonicalDecimals(pageHead, head) < 0) {
        throw new Error('Cloud sync history changed during snapshot recovery. Start MemIndex again to retry.');
      }
      const ops: SyncOp[] = [];
      for (const op of decodeChanges(page.ops)) {
        if (compareCanonicalDecimals(op.seq, head) > 0) break;
        if (op.seq !== incrementCanonicalDecimal(cursor)) throw new Error('Snapshot cloud recovery received a sequence gap.');
        if ('undecodable' in op) throw new Error(`Snapshot cloud recovery cannot decode operation ${op.seq}.`);
        cursor = op.seq;
        ops.push(op);
      }
      visit(ops);
      if (cursor === head) return;
      if (!page.more || ops.length === 0) throw new Error('Snapshot cloud recovery ended before reaching the cloud history.');
    }
  }

  const maxima = { observation: 0, summary: 0, prompt: 0 };
  await scan(ops => {
    for (const op of ops) {
      if (op.origin_device !== deviceId || op.kind === 'mutation') continue;
      maxima[op.kind] = Math.max(maxima[op.kind], canonicalDecimalToSafeInteger(op.origin_id, 'origin_local_id'));
    }
  });
  const { SessionStore } = await import('../sqlite/SessionStore.js');
  const directory = mkdtempSync(join(tmpdir(), 'memindex-cloud-recovery-'));
  let projection: InstanceType<typeof SessionStore> | undefined;
  try {
    projection = new SessionStore(join(directory, 'projection.db'), { syncOpsEnabled: false });
    const stage = projection.db;
    reserveNativeIds(stage, maxima);
    stage.exec('CREATE TABLE recovered_mutations (op_uuid TEXT PRIMARY KEY, rev TEXT NOT NULL)');
    const apply = new SyncApply(stage, { deviceId, recoverOwnOperations: true });
    await scan(ops => {
      const result = apply.applyOps(ops, { epoch, requireContiguous: true });
      if (result.quarantined > 0) throw new Error('Snapshot cloud recovery could not apply every operation. New writes remain paused.');
      for (const op of ops) {
        if (op.origin_device === deviceId && op.kind === 'mutation') {
          stage.query('INSERT OR REPLACE INTO recovered_mutations VALUES (?, ?)').run(op.origin_id, op.rev);
        }
      }
    });
    db.transaction(() => {
      reserveNativeIds(db, maxima);
      mergeSnapshotProjection(db, stage, deviceId, epoch!, head!);
      db.query('DELETE FROM snapshot_sync_recovery WHERE id = 1').run();
    })();
    logger.info('CLOUD_SYNC', 'Snapshot cloud recovery completed', { epoch, head });
  } finally {
    try { projection?.close(); } finally { removeTree(directory, tmpdir()); }
  }
}

function reserveNativeIds(db: Database, maxima: Record<keyof typeof TABLES, number>): void {
  for (const kind of Object.keys(TABLES) as Array<keyof typeof TABLES>) {
    const table = TABLES[kind];
    // sqlite_sequence.name is not unique; update/insert instead of upsert.
    if (db.query('SELECT 1 FROM sqlite_sequence WHERE name = ?').get(table)) {
      db.query('UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?').run(maxima[kind], table);
    } else {
      db.query('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(table, maxima[kind]);
    }
  }
}

/** Merge a fully replayed projection inside the caller's recovery transaction. */
export function mergeSnapshotProjection(db: Database, stage: Database, deviceId: string, epoch: string, head: string): void {
  // Reconcile the final deletion barriers before any survivor is merged. A
  // historical live row must never recreate a session deleted after backup.
  // Local pending deletions remain in db even when absent from the projection.
  for (const deletion of stage.query('SELECT * FROM deleted_sessions').iterate() as Iterable<SessionDeletion>) {
    applySessionDeletion(db, deletion);
  }
  const merge = new SyncApply(db, { deviceId, recoverOwnOperations: true, reconcileSnapshotRows: true });
  // Preserve the existing epoch policy, including republishing native notes
  // missing from a rebuilt log. The merge and its final cursor commit together.
  merge.handleEpoch(epoch);
  db.query("INSERT OR REPLACE INTO sync_state (k, v) VALUES ('cursor', '0')").run();
  let sequence = '0';
  const apply = (op: Omit<SyncOp, 'seq' | 'server_ts'>) => {
    sequence = incrementCanonicalDecimal(sequence);
    const result = merge.applyOps([{ ...op, seq: sequence, server_ts: Date.now() }]);
    if (result.quarantined) throw new Error('Snapshot cloud recovery could not merge every note. New writes remain paused.');
  };
  const isDeleted = (kind: keyof typeof TABLES, row: ProjectionContent): boolean => {
    const entityId = stableDocumentId(kind, row.origin_device_id ?? deviceId, row.origin_local_id ?? String(row.id));
    const deletions = db.query(`SELECT entity_rev FROM sync_entity_heads WHERE entity_id = ? AND deleted = 1
      UNION ALL SELECT entity_rev FROM sync_content_outbox WHERE entity_id = ? AND deleted = 1`)
      .all(entityId, entityId) as Array<{ entity_rev: string }>;
    return deletions.some(deletion => compareCanonicalDecimals(deletion.entity_rev, row.sync_rev) >= 0);
  };

  for (const row of stage.query('SELECT * FROM sync_entity_heads').iterate() as Iterable<ProjectionHead>) {
    const existing = db.query('SELECT entity_rev, operation_sha256 FROM sync_entity_heads WHERE entity_id = ?')
      .get(row.entity_id) as { entity_rev: string; operation_sha256: string } | null;
    const order = existing ? compareCanonicalDecimals(row.entity_rev, existing.entity_rev) : 1;
    if (order === 0 && existing!.operation_sha256 !== row.operation_sha256) {
      throw new Error('Snapshot cloud recovery found conflicting published revisions. New writes remain paused.');
    }
    if (row.deleted) apply({ kind: row.kind, origin_device: row.origin_device_id, origin_id: row.origin_local_id,
      rev: row.entity_rev, body: '{}', entity_id: row.entity_id, entity_rev: row.entity_rev,
      operation_sha256: row.operation_sha256, deleted: true });
    if (order >= 0) {
      db.query(`INSERT OR REPLACE INTO sync_entity_heads
        (entity_id, kind, origin_device_id, origin_local_id, entity_rev, operation_sha256, deleted, updated_at_epoch)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(row.entity_id, row.kind, row.origin_device_id, row.origin_local_id,
          row.entity_rev, row.operation_sha256, row.deleted, row.updated_at_epoch);
    }
    if (row.origin_device_id === deviceId) {
      db.query(`DELETE FROM sync_content_outbox WHERE entity_id = ?
        AND (length(entity_rev) < length(?) OR (length(entity_rev) = length(?) AND entity_rev <= ?))`)
        .run(row.entity_id, row.entity_rev, row.entity_rev, row.entity_rev);
    }
  }
  // Release old unique hash keys for rows this projection will replace. Final
  // hashes may swap between identities, so no insertion order alone is enough.
  // The outer transaction restores these keys if any part of the merge fails.
  for (const row of stage.query('SELECT * FROM observations').iterate() as Iterable<ProjectionContent>) {
    if (isDeleted('observation', row)) continue;
    const targetSession = db.query('SELECT content_session_id, platform_source FROM sdk_sessions WHERE memory_session_id = ?')
      .get(row.memory_session_id as string) as { content_session_id: string; platform_source: string } | null;
    if (isSessionDeleted(db, targetSession?.content_session_id ?? null, targetSession?.platform_source ?? null,
      row.memory_session_id as string)) continue;
    const existing = row.origin_device_id === null
      ? db.query('SELECT id, sync_rev, synced_at FROM observations WHERE id = ? AND origin_device_id IS NULL').get(row.id)
      : db.query('SELECT id, sync_rev, synced_at FROM observations WHERE origin_device_id = ? AND origin_local_id = ?').get(row.origin_device_id, row.origin_local_id);
    const local = existing as { id: number; sync_rev: string; synced_at: number | null } | null;
    if (!local) continue;
    const order = compareCanonicalDecimals(row.sync_rev, local.sync_rev);
    if (order > 0 || (order === 0 && local.synced_at !== null)) {
      db.query('UPDATE observations SET content_hash = NULL WHERE id = ?').run(local.id);
    }
  }
  // Retire deleted identities before inserting replacements with the same hash.
  for (const [kind, table] of Object.entries(TABLES) as Array<[keyof typeof TABLES, string]>) {
    const sql = kind === 'prompt' ? `SELECT r.*, s.memory_session_id, COALESCE(s.project, 'unknown') AS project,
      COALESCE(s.platform_source, 'claude') AS platform_source
      FROM user_prompts r LEFT JOIN sdk_sessions s ON s.id = r.session_db_id` : `SELECT * FROM ${table}`;
    for (const row of stage.query(sql).iterate() as Iterable<ProjectionContent>) {
      const originDevice = row.origin_device_id ?? deviceId;
      const originId = row.origin_local_id ?? String(row.id);
      if (isDeleted(kind, row)) continue;
      apply({ kind, origin_device: originDevice, origin_id: originId,
        rev: String(row.sync_rev), body: JSON.stringify(row) });
    }
  }

  for (const row of stage.query('SELECT * FROM recovered_mutations').iterate() as Iterable<{ op_uuid: string; rev: string }>) {
    db.query('DELETE FROM sync_outbox WHERE op_uuid = ? AND rev = ?').run(row.op_uuid, row.rev);
  }
  for (const row of stage.query('SELECT memory_session_id, content_session_id, platform_source, project, custom_title FROM sdk_sessions').iterate() as Iterable<ProjectionSession>) {
    db.query(`UPDATE sdk_sessions SET project = ?, custom_title = COALESCE(?, custom_title)
      WHERE memory_session_id = ? OR (? IS NULL AND content_session_id = ? AND platform_source = ?)`)
      .run(row.project, row.custom_title, row.memory_session_id, row.memory_session_id, row.content_session_id, row.platform_source);
  }
  for (const row of stage.query("SELECT k, v FROM sync_state WHERE k LIKE 'parked_title:%'").iterate() as Iterable<{ k: string; v: string }>) {
    const memoryPrefix = 'parked_title:mem:';
    const content = row.k.slice('parked_title:content:'.length);
    const separator = content.indexOf(':');
    const target = row.k.startsWith(memoryPrefix) ? { memory_session_id: row.k.slice(memoryPrefix.length) }
      : { platform_source: content.slice(0, separator), content_session_id: content.slice(separator + 1) };
    apply({ kind: 'mutation', origin_device: deviceId, origin_id: row.k, rev: '1',
      body: JSON.stringify({ op: 'set_title', target, fields: { custom_title: row.v } }) });
  }
  // Still-unpublished local mutations were already reflected in the snapshot.
  // Preserve session-only fields, which have no row revision guard of their own.
  for (const row of db.query('SELECT op_uuid, rev, body, canonical_body FROM sync_outbox ORDER BY id').all() as Array<{ op_uuid: string; rev: string; body: string; canonical_body: string | null }>) {
    let body: CanonicalMutation;
    try {
      body = row.canonical_body ? JSON.parse(row.canonical_body).mutation : JSON.parse(row.body);
      validateCanonicalMutation(body);
    } catch { continue; } // ordinary push validation owns malformed queued ops
    if (body.op === 'set_title') {
      apply({ kind: 'mutation', origin_device: deviceId, origin_id: row.op_uuid, rev: row.rev, body: JSON.stringify(body) });
    } else if (body.op === 'remap_project' && typeof body.fields.project === 'string') {
      const clauses: string[] = [];
      const params: string[] = [body.fields.project];
      for (const key of ['project', 'memory_session_id'] as const) {
        if (typeof body.where?.[key] === 'string') {
          clauses.push(`${key} = ?`);
          params.push(body.where[key]);
        }
      }
      // Sessions have no merged_into_project field: that selector only
      // qualifies content rows. Session project/memory selectors still
      // intersect, including the project-wide and merged-only shapes.
      db.query(`UPDATE sdk_sessions SET project = ? WHERE ${clauses.join(' AND ') || '1 = 1'}`).run(...params);
    }
  }
  db.query("INSERT OR REPLACE INTO sync_state (k, v) VALUES ('cursor', ?)").run(head);
}
