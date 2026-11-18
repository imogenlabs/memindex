import type { Database } from 'bun:sqlite';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { logger } from '../../utils/logger.js';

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
