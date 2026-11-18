// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { logger } from '../../utils/logger.js';
import { SessionStore } from './SessionStore.js';

export function getOrCreateManualSession(
  db: Database,
  project: string,
  platformSource: string = DEFAULT_PLATFORM_SOURCE,
): string {
  const normalizedPlatformSource = normalizePlatformSource(platformSource);
  const baseMemorySessionId = `manual-${project}-${normalizedPlatformSource}`;
  const contentSessionId = `manual-content-${project}-${normalizedPlatformSource}`;

  // Recover a previously separated scope before testing the legacy base ID.
  const scoped = db.prepare(`SELECT memory_session_id FROM sdk_sessions
    WHERE content_session_id = ? AND project = ? AND platform_source = ?`)
    .get(contentSessionId, project, normalizedPlatformSource) as { memory_session_id: string } | undefined;
  if (scoped) return scoped.memory_session_id;

  const existing = db.prepare(
    'SELECT memory_session_id, project, platform_source FROM sdk_sessions WHERE memory_session_id = ?',
  ).get(baseMemorySessionId) as { memory_session_id: string; project: string; platform_source: string } | undefined;
  if (existing?.project === project && normalizePlatformSource(existing.platform_source) === normalizedPlatformSource) {
    return existing.memory_session_id;
  }
  const memorySessionId = existing ? `${baseMemorySessionId}-${randomUUID()}` : baseMemorySessionId;

  const now = new Date();
  db.prepare(`
      INSERT INTO sdk_sessions (memory_session_id, content_session_id, project, platform_source, started_at, started_at_epoch, status)
      VALUES (?, ?, ?, ?, ?, ?, 'active')
    `).run(memorySessionId, contentSessionId, project, normalizedPlatformSource, now.toISOString(), now.getTime());

  logger.info('SESSION', 'Created manual session', { memorySessionId, project, platformSource: normalizedPlatformSource });
  return memorySessionId;
}

SessionStore.prototype.getOrCreateManualSession = function (
  this: SessionStore,
  project: string,
  platformSource: string = DEFAULT_PLATFORM_SOURCE,
): string {
  return getOrCreateManualSession(this.db, project, platformSource);
};
