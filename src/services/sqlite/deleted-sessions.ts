import type { Database } from 'bun:sqlite';
import { normalizePlatformSource } from '../../shared/platform-source.js';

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
  db.run('CREATE INDEX IF NOT EXISTS idx_deleted_sessions_memory ON deleted_sessions(memory_session_id)');
}

export function isSessionDeleted(
  db: Database,
  contentSessionId: string | null,
  platformSource?: string,
  memorySessionId?: string | null,
): boolean {
  return !!db.prepare(`
    SELECT 1 FROM deleted_sessions
    WHERE (content_session_id = ? AND platform_source = ?)
      OR (memory_session_id IS NOT NULL AND memory_session_id = ?)
    LIMIT 1
  `).get(contentSessionId, normalizePlatformSource(platformSource), memorySessionId ?? null);
}
