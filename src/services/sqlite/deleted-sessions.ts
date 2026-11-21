import type { Database } from 'bun:sqlite';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { logger } from '../../utils/logger.js';
import { parseCanonicalOperation, type CanonicalContentBody } from '../sync/CanonicalContent.js';

export function createDeletedSessionsSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS deleted_sessions (
      content_session_id TEXT NOT NULL,
      platform_source TEXT NOT NULL,
      memory_session_id TEXT,
      project TEXT NOT NULL,
      deleted_at_epoch INTEGER NOT NULL,
      reason TEXT NOT NULL,
      PRIMARY KEY (platform_source, content_session_id)
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_deleted_sessions_content ON deleted_sessions(content_session_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_deleted_sessions_memory ON deleted_sessions(memory_session_id)');
  db.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_sdk_sessions_insert
    BEFORE INSERT ON sdk_sessions
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')) OR (d.memory_session_id IS NOT NULL AND d.memory_session_id = NEW.memory_session_id))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`);
  db.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_sdk_sessions_update
    BEFORE UPDATE ON sdk_sessions
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')) OR (d.memory_session_id IS NOT NULL AND d.memory_session_id = NEW.memory_session_id))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`);
  db.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_tool_uses_insert
    BEFORE INSERT ON tool_uses
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`);
  db.run(`CREATE TRIGGER IF NOT EXISTS prevent_deleted_tool_uses_update
    BEFORE UPDATE ON tool_uses
    WHEN EXISTS (SELECT 1 FROM deleted_sessions d WHERE (d.content_session_id = NEW.content_session_id AND d.platform_source = COALESCE(NULLIF(NEW.platform_source, ''), 'claude')))
    BEGIN SELECT RAISE(ABORT, 'session_deleted'); END`);
}

/** A null platform checks all sources when the caller cannot resolve the parent identity. */
export function isSessionDeleted(
  db: Database,
  contentSessionId: string | null,
  platformSource?: string | null,
  memorySessionId?: string | null,
): boolean {
  const deleted = !!db.prepare(`
    SELECT 1 FROM deleted_sessions
    WHERE (content_session_id = ? AND (? IS NULL OR platform_source = ?))
      OR (memory_session_id IS NOT NULL AND memory_session_id = ?)
    LIMIT 1
  `).get(contentSessionId, platformSource === null ? null : normalizePlatformSource(platformSource),
    normalizePlatformSource(platformSource), memorySessionId ?? null);
  if (deleted) {
    logger.debug('DB', 'Kept a deleted session deleted', { contentSessionId, memorySessionId: memorySessionId ?? undefined });
  }
  return deleted;
}

export interface SessionDeletion {
  content_session_id: string;
  platform_source: string;
  memory_session_id: string | null;
  project: string;
  deleted_at_epoch: number;
  reason: string;
}

/** Apply a permanent session barrier inside the caller's transaction. */
export function applySessionDeletion(db: Database, deletion: SessionDeletion): void {
  const platform = normalizePlatformSource(deletion.platform_source);
  const sessions = db.query(`SELECT id, memory_session_id, content_session_id, platform_source FROM sdk_sessions
    WHERE (content_session_id = ? AND COALESCE(NULLIF(platform_source, ''), 'claude') = ?)
      OR (memory_session_id IS NOT NULL AND memory_session_id = ?)`)
    .all(deletion.content_session_id, platform, deletion.memory_session_id) as Array<{
      id: number; memory_session_id: string | null; content_session_id: string; platform_source: string;
    }>;
  const existing = db.query('SELECT memory_session_id FROM deleted_sessions WHERE content_session_id = ? AND platform_source = ?')
    .get(deletion.content_session_id, platform) as { memory_session_id: string | null } | null;
  const memories = new Set([deletion.memory_session_id, existing?.memory_session_id ?? null,
    ...sessions.map(session => session.memory_session_id)].filter((id): id is string => id !== null));
  // One tombstone row can fence only one memory identity. Losing an alias
  // would permit memory-only content replay to recreate the deleted session.
  if (memories.size > 1) {
    throw new Error('Snapshot recovery found conflicting session deletion identities. New writes remain paused.');
  }
  const memory = memories.values().next().value ?? null;
  const uploads: Array<{ id: number; body: CanonicalContentBody; matches: boolean }> = [];
  for (const upload of db.query('SELECT id, body, operation_sha256 FROM sync_content_outbox WHERE deleted = 0').all() as Array<{
    id: number; body: string; operation_sha256: string;
  }>) {
    let body: CanonicalContentBody;
    try { body = parseCanonicalOperation({ body: upload.body, operation_sha256: upload.operation_sha256 }); } catch { continue; } // ordinary push validation owns malformed uploads
    const payload = body.payload;
    if (!payload) continue;
    const sameMemory = typeof payload.memory_session_id === 'string' && memories.has(payload.memory_session_id);
    const sameContent = payload.content_session_id === deletion.content_session_id;
    if (sameContent && !sameMemory && !payload.platform_source) {
      throw new Error('Snapshot recovery cannot resolve an orphan prompt upload platform. New writes remain paused.');
    }
    uploads.push({ id: upload.id, body,
      matches: sameMemory || (sameContent && payload.platform_source === platform) });
  }
  const orphanIds: number[] = [];
  for (const prompt of db.query(`SELECT p.id, p.origin_device_id, CAST(p.sync_rev AS TEXT) AS sync_rev FROM user_prompts p
    LEFT JOIN sdk_sessions s ON s.id = p.session_db_id WHERE p.content_session_id = ? AND s.id IS NULL`)
    .all(deletion.content_session_id) as Array<{ id: number; origin_device_id: string | null; sync_rev: string }>) {
    // Orphan prompts have no stored platform. Only immutable bytes at their
    // current revision can prove which platform/session they belong to.
    const proof = prompt.origin_device_id === null ? uploads.find(upload => upload.body.kind === 'prompt'
      && upload.body.origin_local_id === String(prompt.id) && upload.body.entity_rev === prompt.sync_rev
      && upload.body.payload?.content_session_id === deletion.content_session_id) : undefined;
    if (!proof) throw new Error('Snapshot recovery cannot resolve an orphan prompt session. New writes remain paused.');
    if (proof.matches) orphanIds.push(prompt.id);
  }
  db.query(`INSERT INTO deleted_sessions
    (content_session_id, platform_source, memory_session_id, project, deleted_at_epoch, reason)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(platform_source, content_session_id) DO UPDATE SET
      memory_session_id = COALESCE(deleted_sessions.memory_session_id, excluded.memory_session_id),
      deleted_at_epoch = MAX(deleted_sessions.deleted_at_epoch, excluded.deleted_at_epoch)`)
    .run(deletion.content_session_id, platform, memory, deletion.project, deletion.deleted_at_epoch, deletion.reason);

  let removed = 0;
  const retire = (kind: 'observation' | 'summary' | 'prompt', table: string, clause: string, value: string | number) => {
    const rows = db.query(`SELECT id, origin_device_id FROM ${table} WHERE ${clause}`).all(value) as Array<{ id: number; origin_device_id: string | null }>;
    for (const row of rows) {
      // Only native rows can own this device's immutable pending bytes. Keep
      // queued content tombstones; they still have to reach other replicas.
      if (row.origin_device_id === null) db.query('DELETE FROM sync_content_outbox WHERE kind = ? AND origin_local_id = ? AND deleted = 0').run(kind, String(row.id));
      removed++;
    }
    db.query(`DELETE FROM ${table} WHERE ${clause}`).run(value);
  };
  for (const upload of uploads) if (upload.matches) db.query('DELETE FROM sync_content_outbox WHERE id = ?').run(upload.id);
  for (const id of orphanIds) retire('prompt', 'user_prompts', 'id = ?', id);
  for (const id of memories) {
    retire('observation', 'observations', 'memory_session_id = ?', id);
    retire('summary', 'session_summaries', 'memory_session_id = ?', id);
    db.query('DELETE FROM tool_uses WHERE memory_session_id = ?').run(id);
    db.query('DELETE FROM sync_state WHERE k = ?').run(`parked_title:mem:${id}`);
  }
  for (const session of sessions) {
    retire('prompt', 'user_prompts', 'session_db_id = ?', session.id);
    db.query('DELETE FROM tool_uses WHERE session_db_id = ?').run(session.id);
    db.query('DELETE FROM committed_observation_tool_uses WHERE content_session_id = ? AND platform_source = ?')
      .run(session.content_session_id, normalizePlatformSource(session.platform_source));
    db.query('DELETE FROM sdk_sessions WHERE id = ?').run(session.id);
  }
  db.query("DELETE FROM tool_uses WHERE content_session_id = ? AND COALESCE(NULLIF(platform_source, ''), 'claude') = ?")
    .run(deletion.content_session_id, platform);
  db.query('DELETE FROM committed_observation_tool_uses WHERE content_session_id = ? AND platform_source = ?')
    .run(deletion.content_session_id, platform);
  db.query('DELETE FROM sync_state WHERE k = ?').run(`parked_title:content:${platform}:${deletion.content_session_id}`);
  logger.debug('DB', 'Applied synced session deletion', { contentSessionId: deletion.content_session_id, platformSource: platform, removed });
}
