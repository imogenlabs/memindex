import type { Database } from 'bun:sqlite';
import type { ContentKind } from './CanonicalContent.js';
import { affectedByMutationSql, FROZEN_SCOPE, HEAD_MUTATION_SQL, mutationPrerequisiteSql, nativeScope, PENDING_MUTATIONS_SQL } from './SyncScheduling.js';

export interface SyncQueueFlags {
  deviceId: string;
}

export interface SyncQueueKindInventory {
  /** Mutable native revisions not already represented by a frozen revision. */
  nativePending: number;
  /** Includes tombstones; a frozen revision is counted once, not as a native row too. */
  frozenPending: number;
  eligiblePending: number;
  heldPending: number;
  /** Hold reasons may overlap; heldPending is the distinct total. */
  heldSharedState: number;
  heldUnsupportedKind: number;
  heldMutation: number;
  oldestMutationHeldQueuedAt: number | null;
  tombstones: number;
  /** Actual frozen enqueue time. Native rows do not store an enqueue timestamp. */
  oldestQueuedAt: number | null;
  oldestEligibleQueuedAt: number | null;
  /** Record creation time, deliberately not described as queue age. */
  oldestNativeCreatedAt: number | null;
}

export interface SyncQueueInventory {
  observedAt: number;
  kinds: Record<ContentKind, SyncQueueKindInventory>;
  mutations: { pending: number; oldestQueuedAt: number | null };
  /** Subtotals across the content kinds; tombstones lead each kind's turn. */
  tombstones: { pending: number; eligiblePending: number; oldestQueuedAt: number | null };
}

export interface SyncQueueEvidenceSnapshot {
  inventory: SyncQueueInventory | null;
  observedAt: number | null;
  stale: boolean;
  refreshing: boolean;
}

const TABLES: Record<ContentKind, string> = {
  observation: 'observations', summary: 'session_summaries', prompt: 'user_prompts',
};
type Aggregate = { pending: number; eligible: number; shared: number; mutationHeld: number; tombstones: number; oldest: number | null; oldestEligible: number | null; oldestMutationHeld: number | null };

/** Runs only in the dedicated inventory worker (or an explicit test), never in status(). */
export function readSyncQueueInventory(db: Database, flags: SyncQueueFlags): SyncQueueInventory {
  const kinds = {} as SyncQueueInventory['kinds'];
  let tombstones = 0;
  let eligibleTombstones = 0;
  let oldestTombstone: number | null = null;
  // A read transaction makes native/frozen deduplication consistent while the uploader advances.
  const read = db.transaction(() => {
    const deviceSql = (db.prepare('SELECT quote(?) AS value').get(flags.deviceId) as { value: string }).value;
    for (const [kind, table] of Object.entries(TABLES) as Array<[ContentKind, string]>) {
      const scope = nativeScope(kind);
      const nativeAlias = kind === 'prompt' ? 'up' : table;
      const nativeFrom = kind === 'prompt' ? `${table} up LEFT JOIN sdk_sessions s ON up.session_db_id = s.id` : table;
      const nativeHeld = `EXISTS (SELECT 1 FROM ${PENDING_MUTATIONS_SQL} m WHERE ${affectedByMutationSql(scope, deviceSql)})`;
      const shared = '0';
      const allowed = `NOT (${nativeHeld})`;
      const native = db.prepare(`
        SELECT COUNT(*) AS pending, COALESCE(SUM(${allowed}), 0) AS eligible,
          COALESCE(SUM(${shared}), 0) AS shared, COALESCE(SUM(${nativeHeld}), 0) AS mutationHeld,
          MIN(${nativeAlias}.created_at_epoch) AS oldest
        FROM ${nativeFrom} WHERE ${nativeAlias}.synced_at IS NULL AND ${nativeAlias}.origin_device_id IS NULL
          AND (${scope.localId}, ${scope.rev}) NOT IN
            (SELECT origin_local_id, entity_rev FROM sync_content_outbox WHERE kind = ?)
      `).get(kind) as Aggregate;
      // Null list names (including tombstones without payloads) use the existing uploader policy.
      const frozenShared = '0';
      const frozenHeld = `(EXISTS (SELECT 1 FROM ${PENDING_MUTATIONS_SQL} m WHERE
        ${affectedByMutationSql(FROZEN_SCOPE, deviceSql)} AND NOT ${mutationPrerequisiteSql(FROZEN_SCOPE, deviceSql)})
        AND NOT EXISTS (SELECT 1 FROM ${HEAD_MUTATION_SQL} m WHERE ${mutationPrerequisiteSql(FROZEN_SCOPE, deviceSql)}))`;
      const frozenAllowed = `NOT (${frozenHeld})`;
      const frozen = db.prepare(`
        SELECT COUNT(*) AS pending, COALESCE(SUM(${frozenAllowed}), 0) AS eligible,
          COALESCE(SUM(${frozenShared}), 0) AS shared, COALESCE(SUM(${frozenHeld}), 0) AS mutationHeld,
          COALESCE(SUM(o.deleted), 0) AS tombstones, MIN(o.created_at_epoch) AS oldest,
          MIN(CASE WHEN ${frozenAllowed} THEN o.created_at_epoch END) AS oldestEligible,
          MIN(CASE WHEN ${frozenHeld} THEN o.created_at_epoch END) AS oldestMutationHeld
        FROM sync_content_outbox o WHERE o.kind = ?
      `).get(kind) as Aggregate;
      const deleted = db.prepare(`
        SELECT COUNT(*) AS pending, COALESCE(SUM(${frozenAllowed}), 0) AS eligible,
          MIN(o.created_at_epoch) AS oldest FROM sync_content_outbox o WHERE o.kind = ? AND o.deleted = 1
      `).get(kind) as Aggregate;
      const pending = native.pending + frozen.pending;
      const eligible = native.eligible + frozen.eligible;
      kinds[kind] = {
        nativePending: native.pending, frozenPending: frozen.pending, eligiblePending: eligible,
        heldPending: pending - eligible,
        heldSharedState: 0,
        heldUnsupportedKind: 0,
        heldMutation: native.mutationHeld + frozen.mutationHeld, oldestMutationHeldQueuedAt: frozen.oldestMutationHeld,
        tombstones: frozen.tombstones, oldestQueuedAt: frozen.oldest,
        oldestEligibleQueuedAt: frozen.oldestEligible, oldestNativeCreatedAt: native.oldest,
      };
      tombstones += deleted.pending;
      eligibleTombstones += deleted.eligible;
      if (deleted.oldest !== null) oldestTombstone = oldestTombstone === null ? deleted.oldest : Math.min(oldestTombstone, deleted.oldest);
    }
    const mutations = db.prepare('SELECT COUNT(*) AS pending, MIN(created_at_epoch) AS oldestQueuedAt FROM sync_outbox')
      .get() as SyncQueueInventory['mutations'];
    return { observedAt: Date.now(), kinds, mutations,
      tombstones: { pending: tombstones, eligiblePending: eligibleTombstones, oldestQueuedAt: oldestTombstone } };
  });
  return read();
}

