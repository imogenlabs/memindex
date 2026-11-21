
import { initializeDatabaseWithBusyRetry, type DbInitBusyRetryOptions } from './db-init-retry.js';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../sqlite/SessionStore.js';
import { SessionSearch } from '../sqlite/SessionSearch.js';
import { openGuardedSqliteDatabase } from '../sqlite/connection.js';
import { ChromaSync } from '../sync/ChromaSync.js';
import { CloudSync } from '../sync/CloudSync.js';
import { recoverSnapshotSync } from '../sync/SnapshotSyncRecovery.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, DB_PATH, DATA_DIR, ensurePrivateDir } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { clearSyncHealth, defaultSyncHealthFilePath } from '../../shared/sync-health.js';
import { purgeUndrainableSyncOutbox } from '../sync/outbox-purge.js';
import { purgeLinkedToolUses, resolveToolUsesRetentionDays } from '../sqlite/tool-uses.js';
import { acquireWorkerDatabaseLock } from '../infrastructure/SnapshotService.js';
import type { DBSession } from '../worker-types.js';

export class DatabaseManager {
  private db: Database | null = null;
  private sessionStore: SessionStore | null = null;
  private sessionSearch: SessionSearch | null = null;
  private chromaSync: ChromaSync | null = null;
  private releaseDatabaseLock: (() => void) | null = null;
  private cloudSync: CloudSync | null = null;

  async initialize(options: Pick<DbInitBusyRetryOptions, 'shouldStop'> = {}): Promise<void> {
    ensurePrivateDir(DATA_DIR);
    // A worker that was just stopped may still be closing the database; wait for it
    // without blocking this worker's event loop.
    const deadline = Date.now() + 30_000;
    while (!this.releaseDatabaseLock) {
      try {
        this.releaseDatabaseLock = acquireWorkerDatabaseLock();
      } catch (error) {
        if (Date.now() >= deadline || options.shouldStop?.()) throw error;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    try {
      await initializeDatabaseWithBusyRetry({
        initialize: () => this.initializeConnection(),
        close: async () => this.closeConnection(),
      }, options);
    } catch (error) {
      try { this.closeConnection(); } catch (closeError) {
        logger.warn('DB', 'Could not close a failed database initialization', {}, closeError as Error);
      }
      this.releaseDatabaseLock?.();
      this.releaseDatabaseLock = null;
      throw error;
    }
  }

  private async initializeConnection(): Promise<void> {
    this.db = openGuardedSqliteDatabase(DB_PATH);

    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);

    // Cloud sync is active iff token, user id, and Hub URL are all non-empty
    // (CloudSync.isConfigured's exact predicate). Evaluated once here and
    // shared with SessionStore: sync_outbox rows are only ever deleted by
    // CloudSync's ack path, so an install without a CloudSync must not
    // produce mutation ops either — they would accumulate forever.
    const cloudSyncConfigured =
      settings.MEMINDEX_CLOUD_SYNC_TOKEN !== '' &&
      settings.MEMINDEX_CLOUD_SYNC_USER_ID !== '' &&
      settings.MEMINDEX_CLOUD_SYNC_HUB_URL.trim() !== '';

    // The launch schema is SyncHub-native. SessionStore marks any pre-launch
    // local corpus as a nonqueued baseline once; only subsequent writes enter
    // the canonical v2 outbox.
    this.sessionStore = new SessionStore(this.db, { syncOpsEnabled: cloudSyncConfigured, allowSnapshotRecovery: true });
    // No writer, push drain, or search index sees a rolled-back sync history.
    // Keep the original device and native row identities throughout recovery.
    if (cloudSyncConfigured) {
      this.cloudSync = new CloudSync(this.db, settings, { healthFilePath: defaultSyncHealthFilePath() });
    }
    await recoverSnapshotSync(this.db, settings, this.cloudSync?.status().deviceId ?? '');
    this.sessionSearch = new SessionSearch(this.db);

    const chromaEnabled = settings.MEMINDEX_CHROMA_ENABLED !== 'false';
    if (chromaEnabled) {
      this.chromaSync = new ChromaSync('memindex');
    } else {
      logger.info('DB', 'Chroma disabled via MEMINDEX_CHROMA_ENABLED=false, using SQLite-only search');
    }

    // Inactive installs get null so the write-site `getCloudSync()?.notify()`
    // nudges are free no-ops.
    if (!cloudSyncConfigured) {
      // Sync is off: no banner for a feature not in use, and no queue that
      // nothing will ever drain (#4228).
      clearSyncHealth();
      purgeUndrainableSyncOutbox(this.db);
    }

    purgeLinkedToolUses(this.db, resolveToolUsesRetentionDays(settings.MEMINDEX_TOOL_USES_RETENTION_DAYS));

    logger.info('DB', 'Database initialized (shared connection)');
  }

  async close(): Promise<void> {
    try {
      this.closeConnection();
    } finally {
      this.releaseDatabaseLock?.();
      this.releaseDatabaseLock = null;
    }
    logger.info('DB', 'Database closed');
  }

  private closeConnection(): void {
    this.chromaSync = null;

    this.cloudSync?.stop();
    this.cloudSync = null;

    try {
      if (this.sessionStore) this.sessionStore.close();
      else this.db?.close(true);
    } finally {
      this.sessionStore = null;
      this.sessionSearch = null;
      this.db = null;
    }
  }

  getSessionStore(): SessionStore {
    if (!this.sessionStore) {
      throw new Error('Database not initialized');
    }
    return this.sessionStore;
  }

  getSessionSearch(): SessionSearch {
    if (!this.sessionSearch) {
      throw new Error('Database not initialized');
    }
    return this.sessionSearch;
  }

  getChromaSync(): ChromaSync | null {
    return this.chromaSync;
  }

  getCloudSync(): CloudSync | null {
    return this.cloudSync;
  }

  getConnection(): Database {
    if (!this.db) {
      throw new Error('Database not initialized');
    }
    return this.db;
  }

  getSessionById(sessionDbId: number): {
    id: number;
    content_session_id: string;
    memory_session_id: string | null;
    project: string;
    platform_source: string;
    user_prompt: string;
    custom_title: string | null;
    status: string;
    observed_model: string | null;
    observed_billing: string | null;
  } {
    const session = this.getSessionStore().getSessionById(sessionDbId);
    if (!session) {
      throw new Error(`Session ${sessionDbId} not found`);
    }
    return session;
  }

}
