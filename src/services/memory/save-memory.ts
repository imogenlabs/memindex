import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { logChromaWriteFailure } from '../worker/search/errors.js';
import type { DatabaseManager } from '../worker/DatabaseManager.js';
import { logger } from '../../utils/logger.js';
import { replaceObservationFileIndex } from '../sqlite/observations/files.js';
import { computeObservationContentHash } from '../sqlite/observations/store.js';
import { computeTitleNormKey } from '../sqlite/dedup-store.js';
import { DEFAULT_PLATFORM_SOURCE, normalizePlatformSource } from '../../shared/platform-source.js';
import { emitContextInvalidation } from '../../shared/context-invalidation.js';
import { memoryPlatform } from './note-platform.js';
import { noteSubtitle } from './note-summary.js';
import { incrementCanonicalDecimal } from '../sync/CanonicalContent.js';
import { getRedactionConfig, redactJsonStrings, redactSensitive } from '../../utils/redaction.js';

export interface SaveMemoryInput {
  text: string;
  title?: string;
  project?: string;
  metadata?: Record<string, unknown>;
  branch?: string;
  /** With a sourceFingerprint: rewrite the note that already carries it, in place, instead of reporting a duplicate. */
  upsert?: boolean;
  /** What kind of note this is. Notes written by hand are `discovery` unless the caller says otherwise. */
  type?: 'decision' | 'bugfix' | 'feature' | 'refactor' | 'discovery' | 'change';
  /** Files the note is about; the file-context hook shows the note whenever one of them is opened. */
  files?: string[];
}

// Metadata keys that carry replay identity or routing, not content: their
// string values must survive redaction untouched or a replayed save stops
// deduplicating (and `project`, read back as the routing key, would reroute
// the note to a marker-named project) — the same assumed limitation as the
// caller-chosen `input.project`. Only string scalars are identity; a
// non-scalar value under one of these keys is content and is redacted.
const REDACTION_IDENTITY_METADATA_KEYS = new Set(['sourceFingerprint', 'platformSource', 'project']);
const RECOGNIZED_IMPORT_SOURCES = new Set(['jira', 'github-review']);

export function saveMemory(dbManager: DatabaseManager, defaultProject: string, input: SaveMemoryInput) {
  // Redaction runs here, before the transaction and before storage, so every
  // channel that consumes the stored row or the in-memory observation (cloud
  // sync, Chroma) only ever sees the cleaned copy. Disabled (the default) is
  // the identity: redactSensitive/redactJsonStrings return their input untouched.
  const config = getRedactionConfig();
  const text = redactSensitive(input.text, config);
  // An oversize note is refused below, after the replay lookup: a note that
  // was already saved while redaction was off must stay replayable (returning
  // its id stores nothing new), while a new oversize note is refused before
  // storage instead of being silently replaced by the oversize marker and
  // reported as saved.
  const refuseOversize = text.oversize;
  const cleanTitle = input.title === undefined ? undefined : redactSensitive(input.title, config).redacted;
  const cleanMetadata = (() => {
    if (!config.enabled || !input.metadata) return input.metadata;
    const isKeptIdentity = ([k, v]: [string, unknown]) =>
      typeof v === 'string' && (
        REDACTION_IDENTITY_METADATA_KEYS.has(k)
        || (k === 'source' && RECOGNIZED_IMPORT_SOURCES.has(v))
      );
    const kept = Object.fromEntries(Object.entries(input.metadata).filter(isKeptIdentity));
    const rest = Object.fromEntries(Object.entries(input.metadata).filter(entry => !isKeptIdentity(entry)));
    // Metadata keys are stored and synced along with their values, so a
    // secret used as a key must not bypass redaction either. Two keys
    // redacting to the same marker collapse to the last value.
    const walkKeys = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(walkKeys);
      if (node !== null && typeof node === 'object') {
        return Object.fromEntries(Object.entries(node).map(([k, v]) => [redactSensitive(k, config).redacted, walkKeys(v)]));
      }
      return node;
    };
    return { ...(walkKeys(redactJsonStrings(rest, config)) as Record<string, unknown>), ...kept };
  })();
  const cleaned: SaveMemoryInput = { ...input, text: text.redacted, title: cleanTitle, metadata: cleanMetadata };
  const persist = () => persistMemory(dbManager, defaultProject, cleaned, refuseOversize);
  return typeof cleaned.metadata?.sourceFingerprint === 'string'
    ? dbManager.getConnection().transaction(persist).immediate()
    : persist();
}

function persistMemory(dbManager: DatabaseManager, defaultProject: string, input: SaveMemoryInput, refuseOversize = false) {
  const text = input.text.trim();
  if (!text) throw new Error('Memory text must not be empty');
  const { title, metadata } = input;
  const metadataProject = typeof metadata?.project === 'string' && metadata.project.trim() ? metadata.project : '';
  const project = (input.project?.trim() ? input.project : '') || metadataProject || defaultProject;
  const platformSource = memoryPlatform(metadata);
  const sourceFingerprint = typeof metadata?.sourceFingerprint === 'string' ? metadata.sourceFingerprint : undefined;
  if (sourceFingerprint) {
    let existing = dbManager.getConnection().query(`SELECT o.id, o.title FROM observations o
      LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
      WHERE o.project = ? AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?
        AND CASE WHEN json_valid(o.metadata) THEN json_extract(o.metadata, '$.sourceFingerprint') END = ?
      ORDER BY o.id DESC LIMIT 1`).get(project, normalizePlatformSource(platformSource), sourceFingerprint) as { id: number; title: string } | null;
    // Earlier imports used the default Claude manual session. Only a namespaced
    // import fingerprint with no declared source may migrate to its real source;
    // ordinary file replays remain strictly platform-scoped.
    if (!existing && input.upsert && (metadata?.source === 'jira' || metadata?.source === 'github-review')
      && sourceFingerprint.startsWith(`${metadata.source}:`)) {
      existing = dbManager.getConnection().query(`SELECT o.id, o.title FROM observations o
        LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
        WHERE o.project = ? AND COALESCE(NULLIF(s.platform_source, ''), '${DEFAULT_PLATFORM_SOURCE}') = ?
          AND CASE WHEN json_valid(o.metadata) THEN json_extract(o.metadata, '$.sourceFingerprint') END = ?
          AND json_extract(CASE WHEN json_valid(o.metadata) THEN o.metadata ELSE '{}' END, '$.source') IS NULL
          AND json_extract(CASE WHEN json_valid(o.metadata) THEN o.metadata ELSE '{}' END, '$.platformSource') IS NULL
        ORDER BY o.id DESC LIMIT 1`).get(project, DEFAULT_PLATFORM_SOURCE, sourceFingerprint) as { id: number; title: string } | null;
    }
    if (existing && input.upsert) {
      if (refuseOversize) {
        throw new Error('Memory text exceeds the 1M-character redaction limit; shorten the text or disable redaction');
      }
      return rewriteInPlace(dbManager, existing, project, input, text);
    }
    if (existing) return { success: true, id: existing.id, title: existing.title, project, duplicate: true, message: `Memory already saved as observation #${existing.id}` };
  }
  if (refuseOversize) {
    throw new Error('Memory text exceeds the 1M-character redaction limit; shorten the text or disable redaction');
  }
  const store = dbManager.getSessionStore();
  const sessionId = store.getOrCreateManualSession(project, platformSource);
  const observation = {
    type: input.type ?? 'discovery', title: title?.trim() || retainTextHeadTail(text, 60, 0).head.trim() + (text.length > 60 ? '...' : ''),
    subtitle: noteSubtitle(text), facts: [] as string[], narrative: text, concepts: [] as string[],
    files_read: [] as string[], files_modified: input.files ?? [], metadata: metadata ? JSON.stringify(metadata) : null,
  };
  // Explicit saves can revise a repeated title while exact content replays still deduplicate.
  const result = store.storeObservation(sessionId, project, observation, 0, 0, undefined, undefined, { branch: input.branch ?? null, skipTitleDedup: true });
  logger.info('HTTP', 'Manual observation saved', { id: result.id, project, title: observation.title });
  dbManager.getCloudSync()?.notify();
  if (!result.mergedIntoExisting) dbManager.getChromaSync()?.syncObservation(result.id, sessionId, project, observation, 0, result.createdAtEpoch, platformSource).catch(error => {
      logChromaWriteFailure('CHROMA', 'Manual memory sync failed', { id: result.id }, error);
    });
  return { success: true, id: result.id, title: observation.title, project,
    message: result.mergedIntoExisting ? `Memory matches existing observation #${result.id} (counted as a repeat)` : `Memory saved as observation #${result.id}` };
}

/**
 * Replaces the text of a note that is already stored, keeping its id so pins and
 * links to it survive. A note that arrived from another device belongs to that
 * device: it is left alone and reported, never written over.
 */
function rewriteInPlace(
  dbManager: DatabaseManager,
  found: { id: number; title: string },
  project: string,
  input: SaveMemoryInput,
  text: string,
) {
  const existing = { ...found, ...(dbManager.getConnection().query(
    'SELECT memory_session_id, created_at_epoch, origin_device_id, files_read FROM observations WHERE id = ?',
  ).get(found.id) as { memory_session_id: string; created_at_epoch: number; origin_device_id: string | null; files_read: string | null }) };
  if (existing.origin_device_id) {
    return { success: true, id: existing.id, title: existing.title, project, duplicate: true, foreign: true,
      message: `Memory #${existing.id} came from another device and was left as it is` };
  }
  const title = input.title?.trim() || retainTextHeadTail(text, 60, 0).head.trim() + (text.length > 60 ? '...' : '');
  const db = dbManager.getConnection();
  const previousPlatform = (db.prepare('SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ? LIMIT 1')
    .get(existing.memory_session_id) as { platform_source: string | null } | undefined)?.platform_source;
  const platform = normalizePlatformSource(memoryPlatform(input.metadata) ?? previousPlatform);
  const sessionId = platform === normalizePlatformSource(previousPlatform) ? existing.memory_session_id
    : dbManager.getSessionStore().getOrCreateManualSession(project, platform);
  const subtitle = noteSubtitle(text);
  // Bump the sync revision and clear synced_at so cloud sync uploads the new text to the other devices.
  const rev = (db.prepare('SELECT CAST(sync_rev AS TEXT) AS rev FROM observations WHERE id = ?').get(existing.id) as { rev: string }).rev;
  const kind = input.type ?? 'discovery';
  const files = input.files ?? [];
  db.transaction(() => {
    db.prepare(`UPDATE observations SET memory_session_id = ?, title = ?, subtitle = ?, narrative = ?, metadata = ?, type = ?, files_modified = ?, content_hash = ?, title_norm_key = ?, sync_rev = ?, synced_at = NULL
      WHERE id = ? AND origin_device_id IS NULL`).run(
      sessionId, title, subtitle, text, input.metadata ? JSON.stringify(input.metadata) : null, kind, JSON.stringify(files),
      computeObservationContentHash(sessionId, title, text),
      computeTitleNormKey(project, platform, title, false), incrementCanonicalDecimal(rev), existing.id);
    replaceObservationFileIndex(db, existing.id, existing.files_read, JSON.stringify(files));
  }).immediate();
  emitContextInvalidation({ projects: [project] }, 'rewriteManualMemory', 'removal');
  logger.info('HTTP', 'Manual observation rewritten in place', { id: existing.id, project });
  dbManager.getCloudSync()?.notify();
  const observation = {
    type: kind, title, subtitle, facts: [] as string[], narrative: text, concepts: [] as string[],
    files_read: [] as string[], files_modified: files,
  };
  dbManager.getChromaSync()?.syncObservation(existing.id, sessionId, project, observation, 0, existing.created_at_epoch, platform, true).catch(error => {
    logChromaWriteFailure('CHROMA', 'Manual memory re-sync failed', { id: existing.id }, error as Error);
  });
  return { success: true, id: existing.id, title, project, updated: true, message: `Memory #${existing.id} rewritten` };
}
