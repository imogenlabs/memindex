import '../shared/env-compat.js';

import path from 'path';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { spawn } from 'child_process';
import { pathToFileURL } from 'url';
import type { Database } from 'bun:sqlite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { formatHostForUrl, InvalidWorkerPortError, getWorkerPort, getWorkerHost, fetchWithTimeout, isWorkerScriptOutsideRoot, resolvePluginRoot, resolveWorkerScriptPath } from '../shared/worker-utils.js';
import { getCurrentWorkerPid, stopForeignWorker, stopStaleUnlabelledWorker, verifyRestartedWorker } from './restart-verify.js';
import { runShutdownSequence, type WorkerShutdownReason } from './worker-shutdown.js';
import { SnapshotService, SnapshotSkippedError, acquireSnapshotLifecycleLock } from './infrastructure/SnapshotService.js';
import { DATA_DIR, DB_PATH, USER_SETTINGS_PATH, ensurePrivateDir, paths } from '../shared/paths.js';
import { parseRetentionDays } from '../shared/retention-days.js';
import { isHookStdoutClosed } from '../shared/hook-io.js';
import { pruneOldLogs } from './worker/log-retention.js';
import { prunePluginCacheSafely } from '../npx-cli/utils/prune-cache.js';
import { verifyWorkerIdentity, withWorkerAuth } from '../shared/worker-auth.js';
import {
  STANDBY_SELF_EXIT_MS,
  WORKER_STANDBY_ENV,
  clearStandbyRecord,
  isStandbyBoot,
  writeStandbyRecord,
} from '../shared/worker-standby.js';
import { HookSpool, migrateLegacySessionEndReplay } from '../shared/hook-spool.js';
import { HookSpoolDrainer } from './worker/hook-spool-drain.js';
import { HOOK_TIMEOUTS } from '../shared/hook-constants.js';
import { getUptimeSeconds } from '../shared/uptime.js';
import { SettingsDefaultsManager } from '../shared/SettingsDefaultsManager.js';
import { isObserverEnabled } from '../shared/note-writer-switches.js';
import { getAuthMethodDescription } from '../shared/EnvManager.js';
import { logger } from '../utils/logger.js';
import { ChromaMcpManager } from './sync/ChromaMcpManager.js';
import { ChromaSync } from './sync/ChromaSync.js';
import { getMeaningSearchStatus } from './sync/native-vector/embedder.js';
import { runEmbedderProcess } from './sync/native-vector/embedder-process.js';
import { EMBEDDER_COMMAND } from './sync/native-vector/embedder-client.js';
import { openConfiguredSqliteDatabase, SchemaNewerThanBinaryError } from './sqlite/connection.js';
import { configureSupervisorSignalHandlers, getSupervisor, startSupervisor } from '../supervisor/index.js';
import { sanitizeEnv } from '../supervisor/env-sanitizer.js';
import { setRegistryDegradedReporter } from '../supervisor/process-registry.js';

import { resolveWorkerPortForBind } from '../shared/worker-port-fallback.js';
import { refusedWorkerPortMessage } from '../shared/connection-errors.js';
import { ensureWorkerStarted as ensureWorkerStartedShared, getLastWorkerBootFailure, type WorkerStartResult } from './worker-spawner.js';
import { acquireSpawnLock, releaseSpawnLock } from '../shared/worker-spawn-gate.js';
import { snapshotDependencyHealth, type DependencyHealthSnapshot } from '../shared/dependency-health.js';
import { captureEvent, captureException, shutdownTelemetry, enableExceptionAutocaptureForWorker } from './telemetry/telemetry.js';
import { telemetryBuffer } from './telemetry/buffer.js';
import { collectInstallStats } from './telemetry/install-stats.js';
import { runHistoricalBackfill } from './telemetry/backfill.js';
import { runWorkerDependencyPreflight } from './worker/dependency-preflight.js';
import { provisionTreeSitterCliForPluginRoot } from './worker/tree-sitter-cli-provisioning.js';
import { IdleExitMonitor, MIN_IDLE_EXIT_MS, parseIdleExitMs } from './worker/idle-exit-monitor.js';
import { windowsPortFallbackNotice, isIsolatedHome } from '../shared/worker-isolation.js';
import { isWorkerAutostartDisabled } from '../shared/worker-autostart.js';

export { isPluginDisabledInClaudeSettings } from '../shared/plugin-state.js';
import { isPluginDisabledInClaudeSettings } from '../shared/plugin-state.js';
import { resolveRuntimeContext } from './hooks/runtime-selector.js';

declare const __DEFAULT_PACKAGE_VERSION__: string;
const packageVersion = typeof __DEFAULT_PACKAGE_VERSION__ !== 'undefined' ? __DEFAULT_PACKAGE_VERSION__ : '0.0.0-dev';

export const WORKER_BOOT_FAILED_EXIT_CODE = 78;

const BOOT_BIND_DEADLINE_MS = 60_000;

import {
  writePidFile,
  readPidFile,
  removePidFileIfOwner,
  getPlatformTimeout,
  runOneTimeCwdRemap,
  cleanStalePidFile,
  verifyWorkerPidFileOwnership,
  spawnDaemon,
  touchPidFile,
  pinDaemonWorkingDirectory
} from './infrastructure/ProcessManager.js';
import { runOneTimeV12_4_3Cleanup } from './infrastructure/CleanupV12_4_3.js';
import { scheduleOneTimeFtsBloatReclaim } from './infrastructure/FtsMaintenance.js';
import { reclaimGhostListeningPort, startWorkerHeartbeat } from '../shared/port-reclaim.js';
import {
  isPortInUse,
  probePortBind,
  waitForHealth,
  waitForReadiness,
  waitForPortFree,
  httpShutdown
} from './infrastructure/HealthMonitor.js';
import { UNBINDABLE_PORT_REMEDIATION } from '../shared/connection-errors.js';
import { performGracefulShutdown } from './infrastructure/GracefulShutdown.js';
import { adoptMergedWorktrees, adoptMergedWorktreesForAllKnownRepos, emitWorktreeAdoptionInvalidation, formatAdoptionErrors } from './infrastructure/WorktreeAdoption.js';
import { runProjectMergeCommand } from './infrastructure/ProjectMerge.js';
import {
  formatProjectSessionMoveResult,
  parseProjectMoveApplyArgs,
  runProjectMoveSessionsCommand,
} from './infrastructure/ProjectSessionMove.js';

import { Server } from './server/Server.js';
import { InitPhaseTracker } from './server/init-phase.js';
import { buildWorkerOriginPolicy } from './worker/http/middleware.js';
import { BetterAuthRoutes } from '../server/auth/BetterAuthRoutes.js';
import {
  createServerApiKey,
  listServerApiKeys,
  revokeServerApiKey,
  migrateServerApiKeyScopes,
  DEFAULT_LOCAL_API_KEY_SCOPES,
} from '../server/auth/sqlite-api-key-service.js';
import { ServerV1Routes } from '../server/routes/v1/ServerV1Routes.js';

import {
  handleCursorCommand
} from './integrations/CursorHooksInstaller.js';
import {
  handleKimiCommand
} from './integrations/KimiHooksInstaller.js';
import { handleGrokCommand } from './integrations/GrokHooksInstaller.js';
import { handleMuseCommand } from './integrations/MuseHooksInstaller.js';
import { handleCopilotCliCommand } from './integrations/CopilotCliHooksInstaller.js';
import {
  handleAntigravityCliCommand
} from './integrations/AntigravityCliHooksInstaller.js';

import { DatabaseManager } from './worker/DatabaseManager.js';
import { SessionManager } from './worker/SessionManager.js';
import { SSEBroadcaster } from './worker/SSEBroadcaster.js';
import { MemoryFeedInvalidation } from './worker/MemoryFeedInvalidation.js';
import { ClaudeProvider, classifyClaudeError } from './worker/ClaudeProvider.js';
import type { WorkerRef } from './worker/agents/types.js';
import { GeminiProvider, classifyGeminiError } from './worker/GeminiProvider.js';
import { OpenRouterProvider, classifyOpenRouterError } from './worker/OpenRouterProvider.js';
import { OpenAICompatProvider } from './worker/OpenAICompatProvider.js';
import { getSelectedProvider } from './worker/provider-dispatch.js';
import { CodexProvider } from './worker/CodexProvider.js';
import { ClassifiedProviderError, isClassified, type ProviderErrorClass } from './worker/provider-errors.js';
import { PaginationHelper } from './worker/PaginationHelper.js';
import { SettingsManager } from './worker/SettingsManager.js';
import { SearchManager } from './worker/SearchManager.js';
import { parseSearchRecencyWindowMs, SEARCH_CONSTANTS } from './worker/search/types.js';
import { FormattingService } from './worker/FormattingService.js';
import { TimelineService } from './worker/TimelineService.js';
import { SessionEventBroadcaster } from './worker/events/SessionEventBroadcaster.js';
import { SessionCompletionHandler } from './worker/session/SessionCompletionHandler.js';
import { setIngestContext, attachIngestGeneratorStarter, transcriptCheckpointGate } from './worker/http/shared.js';
import { DEFAULT_CONFIG_PATH, DEFAULT_STATE_PATH, expandHomePath, scopeNativeHookBackedCodexWatches, loadTranscriptWatchConfig } from './transcripts/config.js';
import { TranscriptWatcher } from './transcripts/watcher.js';
import { runMemoryCommand } from './memory/cli.js';
import { SyncApply } from './sync/SyncApply.js';
import { ContextCacheService } from './worker/ContextCacheService.js';
import { getContextReadWorker, closeContextReadWorker } from './context/ContextReadWorkerClient.js';
import { SyncClient } from './sync/SyncClient.js';

import { ViewerRoutes } from './worker/http/routes/ViewerRoutes.js';
import { SessionRoutes } from './worker/http/routes/SessionRoutes.js';
import { DataRoutes } from './worker/http/routes/DataRoutes.js';
import { AdvisorRoutes } from './worker/http/routes/AdvisorRoutes.js';
import { WorkStateRoutes } from './worker/http/routes/WorkStateRoutes.js';
import { BottleRoutes } from './worker/http/routes/BottleRoutes.js';
import { HookSpoolRoutes } from './worker/http/routes/HookSpoolRoutes.js';
import { SearchRoutes } from './worker/http/routes/SearchRoutes.js';
import { SettingsRoutes } from './worker/http/routes/SettingsRoutes.js';
import { LogsRoutes } from './worker/http/routes/LogsRoutes.js';
import { MemoryRoutes } from './worker/http/routes/MemoryRoutes.js';
import { PinRoutes } from './worker/http/routes/PinRoutes.js';
import { SavingsRoutes } from './worker/http/routes/SavingsRoutes.js';
import { backfillBranches } from './sqlite/branch-memory.js';
import { workerBranchMemoryEnabled } from '../shared/event-branch.js';
import { MemoryFileWatcher } from './memory/file-watcher.js';
import { parseMemoryWatchRoots } from './memory/config.js';
import { saveMemory } from './memory/save-memory.js';
import { MemoryIngestRoutes } from './worker/http/routes/MemoryIngestRoutes.js';
import { DedupRoutes } from './worker/http/routes/DedupRoutes.js';
import { CorpusRoutes } from './worker/http/routes/CorpusRoutes.js';
import { ChromaRoutes } from './worker/http/routes/ChromaRoutes.js';
import { CloudSyncRoutes } from './worker/http/routes/CloudSyncRoutes.js';
import { ViewerSyncService, ViewerActivity } from './sync/ViewerSyncService.js';

import { CorpusStore } from './worker/knowledge/CorpusStore.js';
import { CorpusBuilder } from './worker/knowledge/CorpusBuilder.js';
import { KnowledgeAgent } from './worker/knowledge/KnowledgeAgent.js';
import { cliFlagValue } from '../shared/cli-flag-value.js';

export interface StatusOutput {
  continue: true;
  suppressOutput?: true;
  status: 'ready' | 'error';
  message?: string;
}

export interface CodexSessionStartOutput {
  continue: true;
  systemMessage?: string;
}

export function buildStatusOutput(
  status: 'ready' | 'error',
  message?: string
): StatusOutput {
  return {
    continue: true,
    status,
    ...(message && { message }),
    suppressOutput: true
  };
}

export function buildCodexSessionStartOutput(
  status: 'ready' | 'error',
  message?: string
): CodexSessionStartOutput {
  // Codex validates SessionStart stdout against its event schema. Keep custom
  // worker status fields and raw diagnostics internal; systemMessage gets only
  // a fixed, actionable summary.
  const portFailure = message ? refusedWorkerPortMessage(message) : null;
  const systemMessage = status === 'error'
    ? (portFailure ? `MemIndex is not saving memory: ${portFailure}` : 'memindex worker failed to start. Run npx memindex doctor.')
    : message
      ? 'memindex worker is still warming up.'
      : undefined;
  return {
    continue: true,
    ...(systemMessage && { systemMessage })
  };
}

export type { WorkerShutdownReason } from './worker-shutdown.js';

const CLEAN_SHUTDOWN_SENTINEL_PATH = path.join(DATA_DIR, '.worker-clean-shutdown');

function writeCleanShutdownSentinel(): void {
  try {
    ensurePrivateDir(DATA_DIR);
    writeFileSync(CLEAN_SHUTDOWN_SENTINEL_PATH, new Date().toISOString());
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.warn('SYSTEM', 'Failed to write clean-shutdown sentinel', { path: CLEAN_SHUTDOWN_SENTINEL_PATH }, error);
    } else {
      logger.warn('SYSTEM', 'Failed to write clean-shutdown sentinel', { path: CLEAN_SHUTDOWN_SENTINEL_PATH }, new Error(String(error)));
    }
  }
}

function readAndClearCleanShutdownSentinel(): string | null {
  if (!existsSync(CLEAN_SHUTDOWN_SENTINEL_PATH)) return null;

  let contents: string | null = null;
  try {
    contents = readFileSync(CLEAN_SHUTDOWN_SENTINEL_PATH, 'utf-8').trim();
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.warn('SYSTEM', 'Failed to read clean-shutdown sentinel', { path: CLEAN_SHUTDOWN_SENTINEL_PATH }, error);
    } else {
      logger.warn('SYSTEM', 'Failed to read clean-shutdown sentinel', { path: CLEAN_SHUTDOWN_SENTINEL_PATH }, new Error(String(error)));
    }
  }
  try {
    unlinkSync(CLEAN_SHUTDOWN_SENTINEL_PATH);
  } catch (error: unknown) {
    if (error instanceof Error) {
      logger.warn('SYSTEM', 'Failed to remove clean-shutdown sentinel', { path: CLEAN_SHUTDOWN_SENTINEL_PATH }, error);
    } else {
      logger.warn('SYSTEM', 'Failed to remove clean-shutdown sentinel', { path: CLEAN_SHUTDOWN_SENTINEL_PATH }, new Error(String(error)));
    }
  }
  return contents;
}

export class WorkerService implements WorkerRef {
  private server: Server;
  private startTime: number = Date.now();
  private previousShutdown: 'clean' | 'crash' | 'unknown' = 'unknown';
  private previousUptimeSeconds: number | null = null;
  private tvToken: string = '';
  private mcpClient: Client;
  /** How long the loopback self-check waits for the MCP child to answer. */
  private mcpLoopbackTimeoutMs: number = 60000;

  private mcpReady: boolean = false;
  private initializationCompleteFlag: boolean = false;
  readonly initPhaseTracker = new InitPhaseTracker();
  private isShuttingDown: boolean = false;
  private snapshotService: SnapshotService | null = null;
  private stopHeartbeat: (() => void) | null = null;
  private bootWatchdog: ReturnType<typeof setTimeout> | null = null;
  private initWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private initWatchdogStartedAt: number = 0;
  private inStandby = false;
  private standbyExitTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSessionResumeTimer: ReturnType<typeof setInterval> | null = null;
  private logRetentionTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionRoutes: SessionRoutes | null = null;
  private readonly hookSpool = new HookSpool();
  private readonly hookSpoolDrainer = new HookSpoolDrainer(this.hookSpool);

  private dbManager: DatabaseManager;
  private sessionManager: SessionManager;
  public sseBroadcaster: SSEBroadcaster;
  private readonly memoryFeedInvalidation: MemoryFeedInvalidation;
  private sdkAgent: ClaudeProvider;
  private geminiAgent: GeminiProvider;
  private openRouterAgent: OpenRouterProvider;
  private openAICompatAgent: OpenAICompatProvider;
  private codexAgent: CodexProvider;
  private paginationHelper: PaginationHelper;
  private settingsManager: SettingsManager;
  private sessionEventBroadcaster: SessionEventBroadcaster;
  private completionHandler: SessionCompletionHandler;
  private corpusStore: CorpusStore;

  private searchRoutes: SearchRoutes | null = null;
  private publicViewerUrl = '';

  private chromaMcpManager: ChromaMcpManager | null = null;
  private transcriptWatcher: TranscriptWatcher | null = null;
  private memoryFileWatcher: MemoryFileWatcher | null = null;
  private syncClient: SyncClient | null = null;
  private readonly viewerActivity = new ViewerActivity(active => this.syncClient?.setViewerActive(active));
  private readonly viewerSync = new ViewerSyncService({
    cloud: () => this.dbManager.getCloudSync(), pull: () => this.syncClient,
    hasViewers: () => this.sseBroadcaster.getClientCount() > 0,
    onChange: sync => this.sseBroadcaster.broadcast({ type: 'sync_status', sync }),
  });
  private contextCacheService: ContextCacheService | null = null;
  private idleExitMonitor: IdleExitMonitor | null = null;
  private initializationComplete: Promise<void>;
  private resolveInitialization!: () => void;

  private lastAiInteraction: {
    timestamp: number;
    success: boolean;
    provider: string;
    error?: string;
  } | null = null;

  private lastBroadcastQueueDepth: number | null = null;

  constructor() {
    this.initializationComplete = new Promise((resolve) => {
      this.resolveInitialization = resolve;
    });

    this.dbManager = new DatabaseManager();
    this.sessionManager = new SessionManager(this.dbManager);
    this.sseBroadcaster = new SSEBroadcaster();
    this.memoryFeedInvalidation = new MemoryFeedInvalidation(this.sseBroadcaster);
    this.memoryFeedInvalidation.start();
    this.sdkAgent = new ClaudeProvider(this.dbManager, this.sessionManager);
    this.geminiAgent = new GeminiProvider(this.dbManager, this.sessionManager);
    this.openRouterAgent = new OpenRouterProvider(this.dbManager, this.sessionManager);
    this.openAICompatAgent = new OpenAICompatProvider(this.dbManager, this.sessionManager);
    this.codexAgent = new CodexProvider(this.dbManager, this.sessionManager);

    this.paginationHelper = new PaginationHelper(this.dbManager);
    this.settingsManager = new SettingsManager(this.dbManager);
    this.sessionEventBroadcaster = new SessionEventBroadcaster(this.sseBroadcaster, this);
    this.completionHandler = new SessionCompletionHandler(
      this.sessionManager,
      this.sessionEventBroadcaster,
      this.dbManager,
    );
    this.corpusStore = new CorpusStore();

    setIngestContext({
      sessionManager: this.sessionManager,
      dbManager: this.dbManager,
      eventBroadcaster: this.sessionEventBroadcaster,
    });

    this.sessionManager.setOnPendingMutate(() => this.broadcastProcessingStatus());

    this.mcpClient = new Client({
      name: 'worker-search-proxy',
      version: packageVersion
    }, { capabilities: {} });

    const workerSettings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const tvToken = (workerSettings.MEMINDEX_TV_TOKEN ?? '').trim();
    this.tvToken = tvToken;
    this.publicViewerUrl = (workerSettings.MEMINDEX_PUBLIC_URL ?? '').trim();

    this.server = new Server({
      localWorkerDataDir: DATA_DIR,
      getInitializationComplete: () => this.initializationCompleteFlag,
      initPhaseSource: this.initPhaseTracker,
      getLastSavedAt: () => this.readLastSavedAt(),
      getNotesPaused: () => !isObserverEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)),
      getMcpReady: () => this.mcpReady,
      getDependencyHealth: () => snapshotDependencyHealth(),
      getMeaningSearchStatus,
      getChromaCrashState: () => this.chromaMcpManager
        ? { ...this.chromaMcpManager.getCrashState(), collectionDrop: ChromaSync.getLastCollectionDrop() }
        : undefined,
      onShutdown: (reason) => this.shutdown(reason ?? 'stop'),
      onRestart: () => this.shutdown('restart'),
      isStandby: () => this.inStandby === true,
      onPromote: () => this.promoteStandby(),
      workerPath: __filename,
      getAiStatus: () => {
        const provider = getSelectedProvider();
        return {
          provider,
          authMethod: provider === 'codex' ? 'Codex CLI subscription' : getAuthMethodDescription(),
          lastInteraction: this.lastAiInteraction
            ? {
                timestamp: this.lastAiInteraction.timestamp,
                success: this.lastAiInteraction.success,
                ...(this.lastAiInteraction.error && { error: this.lastAiInteraction.error }),
              }
            : null,
        };
      },
      preBodyParserRoutes: [
        new BetterAuthRoutes(() => this.dbManager.getConnection()),
      ],
      ...(tvToken ? { remoteReadOnly: { getToken: () => tvToken } } : {}),
      originPolicy: buildWorkerOriginPolicy(workerSettings),
    });

    this.registerRoutes();
    // Terminal handlers are mounted after background initialization adds its last route.

    this.registerSignalHandlers();
  }

  private registerSignalHandlers(): void {
    configureSupervisorSignalHandlers(async () => {
      await this.shutdown('signal');
    });
  }

  private startIdleExitMonitor(settings: ReturnType<typeof SettingsDefaultsManager.loadFromFile>): void {
    const configuredIdleExitMs = parseIdleExitMs(settings.MEMINDEX_IDLE_EXIT_SEC);
    if (configuredIdleExitMs === null) {
      logger.warn('SYSTEM', 'Ignoring invalid MEMINDEX_IDLE_EXIT_SEC (expected a non-negative integer of seconds)', {
        value: settings.MEMINDEX_IDLE_EXIT_SEC,
      });
      return;
    }
    if (configuredIdleExitMs === 0) return;
    // A test or temporary home must not outlive its test, whatever it watches.
    const isolated = isIsolatedHome();
    if (!isolated && isWorkerAutostartDisabled(settings)) {
      logger.warn('SYSTEM', 'Idle exit stays off: MEMINDEX_WORKER_AUTOSTART=false, so nothing would start the worker again', {
        value: settings.MEMINDEX_IDLE_EXIT_SEC,
      });
      return;
    }
    if (!isolated && this.transcriptWatcher !== null) {
      logger.warn('SYSTEM', 'Idle exit stays off: transcript watches are active, and only a running worker captures them', {
        value: settings.MEMINDEX_IDLE_EXIT_SEC,
      });
      return;
    }
    if (!isolated && this.memoryFileWatcher != null) {
      logger.warn('SYSTEM', 'Idle exit stays off: memory-file watches are active, and only a running worker captures them', {
        value: settings.MEMINDEX_IDLE_EXIT_SEC,
      });
      return;
    }
    let idleExitMs = configuredIdleExitMs;
    if (idleExitMs < MIN_IDLE_EXIT_MS) {
      logger.warn('SYSTEM', 'MEMINDEX_IDLE_EXIT_SEC is below the 60 s minimum; using 60', {
        value: settings.MEMINDEX_IDLE_EXIT_SEC,
      });
      idleExitMs = MIN_IDLE_EXIT_MS;
    }

    this.idleExitMonitor = new IdleExitMonitor({
      idleExitMs,
      hasSessionActivitySince: (cutoffMs) => this.sessionManager.hasSessionActivitySince(cutoffMs),
      getQueueDepth: () => this.sessionManager.getTotalQueueDepth(),
      getLastRequestAt: () => this.server.getLastRequestAt(),
      getInFlightRequestCount: () => this.server.getInFlightRequestCount(),
      getViewerClientCount: () => this.sseBroadcaster.getClientCount(),
      getLastAiInteractionAt: () => this.lastAiInteraction?.timestamp ?? null,
      onIdle: () => {
        void this.shutdown('idle').then(
          () => process.exit(0),
          () => process.exit(0),
        );
      },
    });
    this.idleExitMonitor.start();
    logger.info('SYSTEM', 'Idle exit enabled', { idleExitSec: idleExitMs / 1000 });
  }

  private startHookSpoolDrain(): void {
    try {
      migrateLegacySessionEndReplay(this.hookSpool);
    } catch (error: unknown) {
      logger.error('HOOK', 'Legacy SessionEnd replay migration failed; its directory is left in place', {},
        error instanceof Error ? error : new Error(String(error)));
    }
    this.hookSpoolDrainer.start();
  }

  private startPendingSessionResume(sessionRoutes: SessionRoutes): void {
    if (this.pendingSessionResumeTimer !== null || this.isShuttingDown) return;
    this.sessionRoutes = sessionRoutes;
    this.pendingSessionResumeTimer = setInterval(() => {
      if (!this.initializationCompleteFlag || this.isShuttingDown) return;
      sessionRoutes.resumePendingSessions('periodic-resume');
    }, 60_000);
    this.pendingSessionResumeTimer.unref?.();
  }

  private replayPendingToolUses(source: string): void {
    this.sessionRoutes?.replayPendingToolUses(source).catch((error: unknown) => {
      logger.warn('SESSION', 'Tool use replay failed (non-blocking)', { source },
        error instanceof Error ? error : new Error(String(error)));
    });
  }

  private stopPendingSessionResume(): void {
    if (this.pendingSessionResumeTimer !== null) {
      clearInterval(this.pendingSessionResumeTimer);
      this.pendingSessionResumeTimer = null;
    }
  }

  private startLogRetention(): void {
    if (this.logRetentionTimer != null || this.isShuttingDown) return;
    const sweep = async (): Promise<void> => {
      if (this.isShuttingDown) return;
      try {
        const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
        await pruneOldLogs(paths.logsDir(), parseRetentionDays(settings.MEMINDEX_LOG_RETENTION_DAYS));
      } catch (error) {
        logger.warn('SYSTEM', 'Log retention sweep failed; keeping logs until the next sweep', {},
          error instanceof Error ? error : new Error(String(error)));
      }
      try {
        await prunePluginCacheSafely({ additionalProtectedVersions: [packageVersion], prunerVersion: packageVersion });
      } catch (error) {
        logger.warn('SYSTEM', 'Plugin cache sweep failed; keeping versions until the next sweep', {},
          error instanceof Error ? error : new Error(String(error)));
      }
    };
    this.logRetentionTimer = setTimeout(() => {
      void sweep();
      if (this.isShuttingDown) return;
      this.logRetentionTimer = setInterval(() => void sweep(), 24 * 60 * 60 * 1000);
      this.logRetentionTimer.unref?.();
    }, 5 * 60_000);
    this.logRetentionTimer.unref?.();
  }

  private stopLogRetention(): void {
    if (this.logRetentionTimer != null) {
      clearTimeout(this.logRetentionTimer);
      clearInterval(this.logRetentionTimer);
      this.logRetentionTimer = null;
    }
  }

  private registerRoutes(): void {

    this.server.registerRoutes(new ChromaRoutes(this.publicViewerUrl));

    this.server.app.get('/api/context/inject', async (req, res, next) => {
      if (!this.initializationCompleteFlag || !this.searchRoutes) {
        logger.warn('SYSTEM', 'Context requested before initialization complete, returning empty');
        res.status(200).json({ content: [{ type: 'text', text: '' }] });
        return;
      }

      next(); 
    });

    this.server.app.use(['/api', '/v1'], async (req, res, next) => {
      if (
        req.path === '/chroma/status' ||
        req.path === '/health' ||
        req.path === '/readiness' ||
        req.path === '/ready' ||
        req.path === '/version' ||
        req.path === '/settings/dependency-health'
      ) {
        next();
        return;
      }

      if (this.initializationCompleteFlag) {
        next();
        return;
      }

      logger.debug('WORKER', `Request to ${req.method} ${req.path} rejected — DB not initialized`);
      res.status(503).json({
        error: 'Service initializing',
        message: 'Database is still initializing, please retry'
      });
      return;
    });

    this.server.registerRoutes(new HookSpoolRoutes(this.hookSpoolDrainer, this.dbManager));

    this.server.registerRoutes(new ViewerRoutes(this.sseBroadcaster, this.dbManager, this.sessionManager, () => this.viewerSync.getSnapshot(), this.publicViewerUrl));
    const sessionRoutes = new SessionRoutes(this.sessionManager, this.dbManager, this.sdkAgent, this.geminiAgent, this.openRouterAgent, this.sessionEventBroadcaster, this, this.completionHandler, this.codexAgent, this.openAICompatAgent);
    this.server.registerRoutes(sessionRoutes);
    this.startPendingSessionResume(sessionRoutes);
    attachIngestGeneratorStarter((sessionDbId, source) =>
      sessionRoutes.ensureGeneratorRunning(sessionDbId, source),
    );
    this.server.registerRoutes(new DataRoutes(this.paginationHelper, this.dbManager, this.sessionManager, this.sseBroadcaster, this, this.startTime));
    this.server.registerRoutes(new AdvisorRoutes(this.dbManager));
    this.server.registerRoutes(new WorkStateRoutes(this.dbManager));
    this.server.registerRoutes(new BottleRoutes(this.dbManager));
    this.server.registerRoutes(new SettingsRoutes(this.settingsManager, this.publicViewerUrl));
    this.server.registerRoutes(new LogsRoutes(this.publicViewerUrl));
    this.server.registerRoutes(new MemoryRoutes(this.dbManager, 'memindex'));
    this.server.registerRoutes(new MemoryIngestRoutes(this.dbManager));
    this.server.registerRoutes(new PinRoutes(this.dbManager));
    this.server.registerRoutes(new SavingsRoutes(this.dbManager));
    this.server.registerRoutes(new DedupRoutes(this.dbManager));
    this.server.registerRoutes(new ServerV1Routes({
      getDatabase: () => this.dbManager.getConnection(),
    }));
  }

  private detectPreviousShutdown(): void {
    const stalePidInfo = readPidFile();
    const sentinelTimestamp = readAndClearCleanShutdownSentinel();

    if (sentinelTimestamp !== null) {
      this.previousShutdown = 'clean';
      const startedAtMs = stalePidInfo ? Date.parse(stalePidInfo.startedAt) : NaN;
      const stoppedAtMs = Date.parse(sentinelTimestamp);
      if (Number.isFinite(startedAtMs) && Number.isFinite(stoppedAtMs) && stoppedAtMs >= startedAtMs) {
        this.previousUptimeSeconds = Math.floor((stoppedAtMs - startedAtMs) / 1000);
      }
    } else if (stalePidInfo) {
      this.previousShutdown = 'crash';
    } else {
      this.previousShutdown = 'unknown';
    }
  }

  async start(): Promise<void> {
    const release = acquireSnapshotLifecycleLock();
    try {
      await this.startWithSnapshotLock();
    } finally {
      release();
    }
  }

  private async startWithSnapshotLock(): Promise<void> {
    const port = getWorkerPort();
    const host = getWorkerHost();

    this.installTelemetryBridges();

    this.bootWatchdog = setTimeout(() => {
      logger.failure('SYSTEM', 'Worker boot timed out before binding port — exiting', {
        host,
        port,
        deadlineMs: BOOT_BIND_DEADLINE_MS,
      });
      process.exit(WORKER_BOOT_FAILED_EXIT_CODE);
    }, BOOT_BIND_DEADLINE_MS);

    this.detectPreviousShutdown();

    await startSupervisor();

    logger.info('SYSTEM', 'Binding worker HTTP server', { host, port });
    await this.server.listen(port, host);

    clearTimeout(this.bootWatchdog);
    this.bootWatchdog = null;

    this.finishBoot(host, port);
  }

  private installTelemetryBridges(): void {
    enableExceptionAutocaptureForWorker();
    logger.setErrorSink((err) => captureException(err));
    setRegistryDegradedReporter(({ errorCategory }) =>
      captureEvent('supervisor_registry_degraded', { error_category: errorCategory })
    );
  }

  async startStandby(): Promise<void> {
    const host = '127.0.0.1';
    this.inStandby = true;
    this.standbyExitTimer = setTimeout(() => {
      logger.warn('SYSTEM', 'The updated worker was never asked to take over, so it is leaving; the running worker keeps serving', {
        waitedMs: STANDBY_SELF_EXIT_MS,
      });
      clearStandbyRecord(process.pid);
      process.exit(0);
    }, STANDBY_SELF_EXIT_MS);

    await this.server.listen(0, host);
    const port = this.server.boundPort();
    if (port === null) throw new Error('standby listener has no port');
    writeStandbyRecord({ pid: process.pid, port, version: packageVersion, startedAt: new Date().toISOString() });
    logger.info('SYSTEM', 'Updated worker is waiting to take over', { host, port, version: packageVersion, pid: process.pid });
  }

  private async promoteStandby(): Promise<void> {
    if (this.inStandby !== true) throw new Error('not in standby');
    const release = acquireSnapshotLifecycleLock();
    this.inStandby = false;
    if (this.standbyExitTimer) clearTimeout(this.standbyExitTimer);
    this.standbyExitTimer = null;
    const port = getWorkerPort();
    const host = getWorkerHost();
    try {
      this.installTelemetryBridges();
      this.detectPreviousShutdown();
      await startSupervisor();
      logger.info('SYSTEM', 'Updated worker taking over the worker port', { host, port });
      await this.server.relisten(port, host);
      clearStandbyRecord(process.pid);
      this.finishBoot(host, port);
    } catch (error: unknown) {
      logger.failure('SYSTEM', 'The updated worker could not take over the worker port; a new worker will be started instead', {
        host,
        port,
      }, error instanceof Error ? error : new Error(String(error)));
      clearStandbyRecord(process.pid);
      removePidFileIfOwner(process.pid);
      setTimeout(() => process.exit(WORKER_BOOT_FAILED_EXIT_CODE), 250);
      throw error;
    } finally {
      release();
    }
  }

  private finishBoot(host: string, port: number): void {
    const owner = writePidFile({
      pid: process.pid,
      port,
      startedAt: new Date().toISOString()
    });
    this.stopHeartbeat?.();
    this.stopHeartbeat = startWorkerHeartbeat({
      owner,
      pidFilePath: paths.workerPid(),
      isShuttingDown: () => this.isShuttingDown,
      readLastResponseAtMs: () => this.server.getLastResponseFinishedAt(),
    });
    if (this.tvToken) {
      logger.info('SYSTEM', 'Observation TV remote broadcast enabled', {
        host,
        allowedPaths: ['/tv', '/tv.html', '/stream', 'GET /api/observations'],
      });
    } else if (host !== '127.0.0.1' && host !== '::1' && host !== '::ffff:127.0.0.1' && host !== 'localhost') {
      logger.warn(
        'SECURITY',
        'Worker bound to a non-loopback host with no MEMINDEX_TV_TOKEN — the full worker API, including provider API keys via GET /api/settings, is reachable from the network',
        { host }
      );
    }

    getSupervisor().registerProcess('worker', {
      pid: process.pid,
      type: 'worker',
      startedAt: new Date().toISOString()
    });

    logger.info('SYSTEM', 'Worker started', { host, port, pid: process.pid });

    this.initializeBackground().catch((error) => {
      logger.error('SYSTEM', 'Background initialization failed', {}, error as Error);
    });
  }

  private readLastSavedAt(): number | null {
    try {
      const row = this.dbManager.getConnection()
        .prepare('SELECT MAX(created_at_epoch) AS newest FROM observations')
        .get() as { newest: number | null } | null;
      return row?.newest ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Logs a periodic warning while background init has not settled (#6908). A
   * wedged init is otherwise silent: the worker answers /health and streams
   * the /api/ready pings from its event loop, so every external probe reports
   * "alive but booting" and nothing in the log says which step is holding init
   * up. One warn a minute names the current boot phase and the elapsed time,
   * so the log answers "which step held it up" on its own. Diagnostics only:
   * this never fails or restarts the worker — a serving worker that keeps
   * answering while an await hangs is still the owner's running install.
   */
  // 60s: one line a minute keeps a multi-hour stall to about 60 log lines an
  // hour while still dating the stall to the minute.
  private startInitWatchdog(intervalMs: number = 60_000): void {
    this.stopInitWatchdog();
    this.initWatchdogStartedAt = Date.now();
    const timer = setInterval(() => {
      if (this.isShuttingDown) {
        this.stopInitWatchdog();
        return;
      }
      logger.warn('WORKER', 'Background initialization still running', {
        phase: this.initPhaseTracker.getInitPhase().phase,
        elapsedMs: Date.now() - this.initWatchdogStartedAt,
      });
    }, intervalMs);
    timer.unref?.();
    this.initWatchdogTimer = timer;
  }

  private stopInitWatchdog(): void {
    if (this.initWatchdogTimer != null) {
      clearInterval(this.initWatchdogTimer);
      this.initWatchdogTimer = null;
    }
  }

  private async initializeBackground(): Promise<void> {
    try {
      logger.info('WORKER', 'Background initialization starting...');
      this.startInitWatchdog();

      const { ModeManager } = await import('./domain/ModeManager.js');
      const { SettingsDefaultsManager } = await import('../shared/SettingsDefaultsManager.js');
      const { USER_SETTINGS_PATH } = await import('../shared/paths.js');

      const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);

      const modeId = settings.MEMINDEX_MODE;
      ModeManager.getInstance().loadMode(modeId);
      logger.info('SYSTEM', `Mode loaded: ${modeId}`);

      const dependencyHealth = await runWorkerDependencyPreflight({
        settings,
        classifyClaudeError,
      });
      if (dependencyHealth.degraded) {
        logger.warn('SYSTEM', 'Dependency preflight found degraded optional setup', {
          statuses: dependencyHealth.statuses.map(status => ({
            dependency: status.dependency,
            kind: status.kind,
            message: status.message,
          })),
        });
      } else {
        logger.info('SYSTEM', 'Dependency preflight passed');
      }

      const pluginRoot = path.dirname(__dirname);
      provisionTreeSitterCliForPluginRoot(pluginRoot).catch(error => {
        logger.warn('SYSTEM', 'tree-sitter CLI provisioning failed: smart_search, smart_outline and smart_unfold cannot parse, and the File Read Gate stays off, until the next worker start retries (or npx memindex repair)', { pluginRoot }, error instanceof Error ? error : new Error(String(error)));
      });

      const chromaEnabled = settings.MEMINDEX_CHROMA_ENABLED !== 'false';
      if (chromaEnabled) {
        this.chromaMcpManager = ChromaMcpManager.getInstance();
        logger.info('SYSTEM', this.chromaMcpManager.usesBuiltInSearch()
          ? 'Search by meaning runs inside the worker (no chroma-mcp, no Python)'
          : 'ChromaMcpManager initialized (lazy - connects on first use)');
      } else {
        logger.info('SYSTEM', 'Chroma disabled via MEMINDEX_CHROMA_ENABLED=false, skipping ChromaMcpManager');
      }

      logger.info('WORKER', 'Initializing database manager...');
      await this.dbManager.initialize({ shouldStop: () => this.isShuttingDown });
      if (this.isShuttingDown) return;
      logger.info('WORKER', 'Checking for one-time CWD remap...');
      await runOneTimeCwdRemap();
      this.initPhaseTracker.setInitPhase('db_ready');

      if (!this.isShuttingDown) {
        try {
          this.snapshotService = new SnapshotService();
          this.snapshotService.start();
        } catch (error) {
          logger.warn('DB', 'Could not schedule memory snapshots', {}, error instanceof Error ? error : new Error(String(error)));
        }
      }

      this.startLogRetention();
      this.startHookSpoolDrain();

      runOneTimeV12_4_3Cleanup();

      scheduleOneTimeFtsBloatReclaim(this.dbManager.getConnection());

      logger.info('WORKER', 'Adopting merged worktrees (background)...');
      adoptMergedWorktreesForAllKnownRepos({}).then(adoptions => {
        if (adoptions) {
          for (const adoption of adoptions) {
            if (emitWorktreeAdoptionInvalidation(adoption)) {
              logger.info('SYSTEM', 'Merged worktrees adopted in background', adoption);
            }
            if (adoption.errors.length > 0) {
              logger.warn('SYSTEM', 'Worktree adoption had per-branch errors', {
                repoPath: adoption.repoPath,
                errors: formatAdoptionErrors(adoption.errors)
              });
            }
          }
        }
      }).catch(err => {
        logger.error('WORKER', 'Worktree adoption failed (background)', {}, err instanceof Error ? err : new Error(String(err)));
      });

      // Two-lane sync pull loop (plan Phase 3 task 3). Constructed only when
      // CloudSync is active AND resolved a device id (fail-closed identity —
      // SyncApply refuses to run under a second identity source). ChromaSync
      // is forwarded so pulled rows land in vector search too. The session
      // activity signal is SessionManager's in-memory session map — the same
      // count the health endpoint reports.
      const cloudSyncForPull = this.dbManager.getCloudSync();
      const pullDeviceId = cloudSyncForPull?.status().deviceId ?? '';
      const pullHubUrl = cloudSyncForPull?.requestHubUrl() ?? null;
      if (cloudSyncForPull && pullDeviceId !== '' && pullHubUrl) {
        const syncApply = new SyncApply(this.dbManager.getConnection(), {
          deviceId: pullDeviceId,
          chromaSync: this.dbManager.getChromaSync(),
        });
        this.syncClient = new SyncClient(syncApply, {
          hubUrl: pullHubUrl,
          token: settings.MEMINDEX_CLOUD_SYNC_TOKEN,
          userId: settings.MEMINDEX_CLOUD_SYNC_USER_ID,
          deviceId: pullDeviceId,
          deviceName: settings.MEMINDEX_CLOUD_SYNC_DEVICE_NAME,
          isSessionActive: () => this.sessionManager.getActiveSessionCount() > 0,
          // Advisory WebSocket (plan Phase 4): enabled by default alongside
          // the hub URL; MEMINDEX_CLOUD_SYNC_WS='false' pins HTTP-only.
          wsEnabled: settings.MEMINDEX_CLOUD_SYNC_WS !== 'false',
          // While the socket is live, pushes debounce at the fast tier —
          // fan-out makes the push the delivery (Phase 4 task 3).
          onSocketLiveChange: (live) => cloudSyncForPull.setFastDebounce(live),
        });
        // Push piggyback: a flush that reveals unseen hub ops pulls without
        // waiting for the poll timer (free poll for the active device).
        cloudSyncForPull.setHeadSeqListener((headSeq) => this.syncClient?.onHeadSeq(headSeq));
        // Kill-switch piggyback (plan Phase 5 task 2): push responses carry
        // X-Sync-Mode while the hub's kill switch is tripped — 'poll' drops
        // the advisory socket and suppresses reconnects; SyncClient's own
        // pulls carry the same header, and its disappearance resumes the
        // socket. Product stays complete on the Phase 3 poll path.
        cloudSyncForPull.setSyncModeListener((mode) => this.syncClient?.onSyncModeHint(mode));
      }

      logger.info('WORKER', 'Initializing search services...');
      const formattingService = new FormattingService();
      const timelineService = new TimelineService();
      const parsedRecencyWindowMs = parseSearchRecencyWindowMs(settings.MEMINDEX_SEARCH_RECENCY_DAYS);
      if (parsedRecencyWindowMs === null) {
        logger.warn('WORKER', `MEMINDEX_SEARCH_RECENCY_DAYS: invalid value "${settings.MEMINDEX_SEARCH_RECENCY_DAYS}" — keeping the default ${SEARCH_CONSTANTS.RECENCY_WINDOW_MS / 86_400_000}-day window. Use a non-negative integer of days; 0 disables the window.`, { value: settings.MEMINDEX_SEARCH_RECENCY_DAYS });
      }
      const searchRecencyWindowMs = parsedRecencyWindowMs ?? SEARCH_CONSTANTS.RECENCY_WINDOW_MS;
      const contextReader = getContextReadWorker();
      const searchManager = new SearchManager(
        this.dbManager.getSessionSearch(),
        this.dbManager.getSessionStore(),
        this.dbManager.getChromaSync(),
        formattingService,
        timelineService,
        searchRecencyWindowMs,
        contextReader
      );
      this.contextCacheService = new ContextCacheService({
        renderVariant: (keys) => {
          if (!this.searchRoutes) throw new Error('Context cache render before search routes exist');
          return this.searchRoutes.renderContextVariant(keys);
        },
        expandProjectReadKeys: (projects) => contextReader.readKeys(projects),
        readFreshness: (projects) => contextReader.freshness(projects),
        listCatalogProjects: () => this.dbManager.getSessionStore().getProjectCatalog().projects,
        // Local-first: the local db is the source of truth, so the files are
        // servable with or without cloud sync. Sync applies other devices' ops in
        // the background, and every applied op invalidates the files (SyncApply).
      });
      this.searchRoutes = new SearchRoutes(searchManager, this.contextCacheService, this.syncClient, contextReader);
      this.server.registerRoutes(this.searchRoutes);
      this.contextCacheService.start();
      logger.info('WORKER', 'SearchManager initialized and search routes registered');

      const corpusBuilder = new CorpusBuilder(
        this.dbManager.getSessionStore(),
        searchManager.getOrchestrator(),
        this.corpusStore
      );
      const knowledgeAgent = new KnowledgeAgent(this.corpusStore, {
        gemini: this.geminiAgent,
        openrouter: this.openRouterAgent,
        codex: this.codexAgent,
        'openai-compatible': this.openAICompatAgent,
      });
      this.server.registerRoutes(new CorpusRoutes(this.corpusStore, corpusBuilder, knowledgeAgent));
      logger.info('WORKER', 'CorpusRoutes registered');

      // Cloud sync status endpoint. Registered late (SearchRoutes pattern)
      // because it reads dbManager.getCloudSync(), which exists only after
      // dbManager.initialize() above — and unconditionally, so an
      // unconfigured install answers {configured: false} instead of 404.
      this.server.registerRoutes(new CloudSyncRoutes(this.dbManager, this.viewerSync, (id, visible, sequence) => this.viewerActivity.update(id, visible, sequence)));
      logger.info('WORKER', 'CloudSyncRoutes registered');
      this.viewerSync.start();
      this.server.finalizeRoutes();
      this.initPhaseTracker.setInitPhase('routes_ready');

      this.initializationCompleteFlag = true;
      this.resolveInitialization();
      this.initPhaseTracker.setInitPhase('ready');
      logger.info('SYSTEM', 'Core initialization complete (DB + search ready)');

      this.replayPendingToolUses('startup');

      const buildLifecycleProps = (): Record<string, unknown> => {
        const props: Record<string, unknown> = {
          runtime_mode: 'worker',
          provider: settings.MEMINDEX_PROVIDER,
          mode: settings.MEMINDEX_MODE,
        };
        try {
          const row = this.dbManager.getConnection()
            .query(`SELECT platform_source FROM sdk_sessions
                    WHERE platform_source IS NOT NULL AND platform_source != ''
                    ORDER BY id DESC LIMIT 1`)
            .get() as { platform_source?: string } | null;
          if (row?.platform_source) props.ide = row.platform_source;
        } catch (error) {
          logger.debug('SYSTEM', 'ide lookup for lifecycle telemetry failed', {}, error instanceof Error ? error : new Error(String(error)));
        }
        try {
          Object.assign(props, collectInstallStats(this.dbManager.getConnection()));
        } catch (error) {
          logger.debug('SYSTEM', 'Install stats snapshot failed', {}, error instanceof Error ? error : new Error(String(error)));
        }
        const memory = process.memoryUsage();
        props.process_rss_mb = Math.round(memory.rss / 1024 / 1024);
        props.heap_used_mb = Math.round(memory.heapUsed / 1024 / 1024);
        return props;
      };
      captureEvent('worker_started', {
        trigger: 'start',
        duration_ms: Date.now() - this.startTime,
        previous_shutdown: this.previousShutdown,
        ...(this.previousUptimeSeconds !== null && { previous_uptime_seconds: this.previousUptimeSeconds }),
        ...buildLifecycleProps(),
      }, { person: true });
      telemetryBuffer.start();

      runHistoricalBackfill(this.dbManager.getConnection()).catch(error => {
        logger.error('SYSTEM', 'Telemetry historical backfill failed (non-blocking)', {}, error as Error);
      });

      await this.startTranscriptWatcher(settings);
      try {
        const roots = parseMemoryWatchRoots(settings.MEMINDEX_MEMORY_WATCH_ROOTS);
        if (roots.length) {
          this.memoryFileWatcher = new MemoryFileWatcher(roots, input => saveMemory(this.dbManager, 'memindex', input));
          this.memoryFileWatcher.start();
        }
      } catch (error) {
        logger.warn('HOOK', 'Memory folder bridge configuration unavailable', { error: error instanceof Error ? error.message : String(error) });
      }

      if (workerBranchMemoryEnabled()) {
        backfillBranches(this.dbManager.getSessionStore().db).then(result => {
          if (result.tagged > 0) logger.info('DB', 'Tagged earlier notes with the branch they were written on', result);
        }).catch(error => {
          logger.warn('DB', 'Branch backfill failed (non-blocking)', {}, error as Error);
        });
      }

      if (this.chromaMcpManager) {
        ChromaSync.registerBackfillStore(this.dbManager.getSessionStore());
        ChromaSync.backfillAllProjects(this.dbManager.getSessionStore()).then(completed => {
          if (completed) {
            logger.info('CHROMA_SYNC', 'Backfill check complete for all projects');
          } else {
            logger.info('CHROMA_SYNC', 'Backfill check ended before every project finished; the next start resumes from the saved watermarks');
          }
        }).catch(error => {
          logger.error('CHROMA_SYNC', 'Backfill failed (non-blocking)', {}, error as Error);
        });
      }

      // Cloud sync startup drain (non-blocking). The database is the queue:
      // eligible post-launch writes remain `synced_at IS NULL`, so this one
      // kick handles catch-up and retry without migrating the pre-launch
      // baseline. Null when no token/user id/hub URL is configured
      // (DatabaseManager gates construction).
      this.dbManager.getCloudSync()?.start();
      // Pull loop start (plan Phase 3 task 3): immediate catch-up pull, then
      // 30 s active / 5 min idle / suspended after 1 h without sessions.
      this.syncClient?.start();

      const mcpServerPath = path.join(__dirname, 'mcp-server.cjs');
      this.mcpReady = existsSync(mcpServerPath);

      this.runMcpSelfCheck(mcpServerPath).catch(err => {
        logger.debug('WORKER', 'MCP self-check failed (non-fatal)', { error: err.message });
      });

      this.startIdleExitMonitor(settings);

      return;
    } catch (error) {
      if (error instanceof SchemaNewerThanBinaryError) {
        logger.error('SYSTEM', error.message);
      } else {
        logger.error('SYSTEM', 'Background initialization failed', {}, error instanceof Error ? error : undefined);
      }
      if (!this.initializationCompleteFlag) {
        this.initPhaseTracker.setInitPhase('failed', error instanceof Error ? error.message : String(error));
      }
      // Failed starts still answer unknown paths and forwarded errors with JSON.
      if (!this.server.routesFinalized) this.server.finalizeRoutes();
    } finally {
      // Success, failure, or an early shutdown return all settle init: stop
      // the minute-by-minute "still running" warnings with it.
      this.stopInitWatchdog();
    }
  }

  private async runMcpSelfCheck(mcpServerPath: string): Promise<void> {
    try {
      await this.connectMcpLoopback(mcpServerPath);
    } catch (error) {
      logger.warn('WORKER', 'MCP loopback self-check failed', {}, error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async connectMcpLoopback(mcpServerPath: string): Promise<void> {
    getSupervisor().assertCanSpawn('mcp server');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [mcpServerPath],
      env: Object.fromEntries(
        Object.entries(sanitizeEnv(process.env)).filter(([, value]) => value !== undefined)
      ) as Record<string, string>
    });

    const mcpConnectionPromise = this.mcpClient.connect(transport);

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(
        () => reject(new Error('MCP connection timeout')),
        this.mcpLoopbackTimeoutMs
      );
    });

    try {
      await Promise.race([mcpConnectionPromise, timeoutPromise]);
      logger.info('WORKER', 'MCP loopback self-check connected successfully');
    } finally {
      // Closing only after a successful race left the child this transport spawned
      // running when the connect timed out.
      await transport.close();
    }
  }

  private async startTranscriptWatcher(settings: ReturnType<typeof SettingsDefaultsManager.loadFromFile>): Promise<void> {
    const transcriptsEnabled = settings.MEMINDEX_TRANSCRIPTS_ENABLED !== 'false';
    if (!transcriptsEnabled) {
      logger.info('TRANSCRIPT', 'Transcript watcher disabled via MEMINDEX_TRANSCRIPTS_ENABLED=false');
      return;
    }

    const configPath = settings.MEMINDEX_TRANSCRIPTS_CONFIG_PATH || DEFAULT_CONFIG_PATH;
    const resolvedConfigPath = expandHomePath(configPath);

    if (!existsSync(resolvedConfigPath)) {
      logger.info('TRANSCRIPT', 'Transcript watcher config not found; skipping automatic transcript capture', {
        configPath: resolvedConfigPath
      });
      return;
    }

    let loadedConfig: ReturnType<typeof scopeNativeHookBackedCodexWatches>;
    try {
      loadedConfig = scopeNativeHookBackedCodexWatches(loadTranscriptWatchConfig(configPath), settings);
    } catch (error) {
      logger.error('TRANSCRIPT', 'Invalid transcript watch config (continuing without transcript ingestion)', {
        configPath: resolvedConfigPath
      }, error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const { config: transcriptConfig, scoped, removed } = loadedConfig;
    const statePath = expandHomePath(transcriptConfig.stateFile ?? DEFAULT_STATE_PATH);

    if (scoped > 0) {
      logger.info('TRANSCRIPT', 'Scoped Codex transcript watch to subagent sessions; native hooks own top-level sessions', {
        scoped,
        enabledBy: 'MEMINDEX_CODEX_SUBAGENT_INGESTION=true',
        skipSetting: 'MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS=true',
      });
    }
    if (removed > 0) {
      logger.info('TRANSCRIPT', 'Skipped Codex transcript watch: native hooks own top-level sessions; Codex subagent capture is opt-in', {
        removed,
        subagentOptInSetting: 'MEMINDEX_CODEX_SUBAGENT_INGESTION=true',
      });
    }

    if (transcriptConfig.watches.length === 0) {
      logger.info('TRANSCRIPT', 'Transcript watcher config has no active watches; skipping automatic transcript capture', {
        configPath: resolvedConfigPath,
      });
      return;
    }

    try {
      this.transcriptWatcher = new TranscriptWatcher(transcriptConfig, statePath, 'in-process', transcriptCheckpointGate);
      await this.transcriptWatcher.start();
    } catch (error) {
      this.transcriptWatcher?.stop();
      this.transcriptWatcher = null;
      if (error instanceof Error) {
        logger.error('WORKER', 'Failed to start transcript watcher (continuing without transcript ingestion)', {
          configPath: resolvedConfigPath
        }, error);
      } else {
        logger.error('WORKER', 'Failed to start transcript watcher with non-Error (continuing without transcript ingestion)', {
          configPath: resolvedConfigPath
        }, new Error(String(error)));
      }
      return;
    }
    logger.info('TRANSCRIPT', 'Transcript watcher started', {
      configPath: resolvedConfigPath,
      statePath,
      watches: transcriptConfig.watches.length
    });
  }

  private async terminateSession(sessionDbId: number, reason: string): Promise<void> {
    logger.info('SYSTEM', 'Session terminated', { sessionId: sessionDbId, reason });

    await this.completionHandler.finalizeSession(sessionDbId);

    this.sessionManager.removeSessionImmediate(sessionDbId);
  }

  async shutdown(reason: WorkerShutdownReason = 'stop'): Promise<void> {
    if (this.inStandby === true) {
      logger.info('SYSTEM', 'Updated worker in standby stopping', { reason });
      clearStandbyRecord(process.pid);
      process.exit(0);
    }
    await runShutdownSequence({
      reason,
      isShuttingDown: () => this.isShuttingDown,
      markShuttingDown: () => { this.isShuttingDown = true; },
      beforeGracefulShutdown: async () => {
        this.memoryFeedInvalidation.close();
        this.stopHeartbeat?.();
        this.stopHeartbeat = null;
        await this.snapshotService?.stop();
        this.snapshotService = null;
        this.stopLogRetention();
        this.stopPendingSessionResume();
        this.hookSpoolDrainer.stop();
        this.idleExitMonitor?.stop();
        this.idleExitMonitor = null;
        this.contextCacheService?.stop();
        this.contextCacheService = null;
        this.memoryFileWatcher?.stop();
        this.memoryFileWatcher = null;

        await this.codexAgent.close();
        if (this.transcriptWatcher) {
          this.transcriptWatcher.stop();
          this.transcriptWatcher = null;
          logger.info('TRANSCRIPT', 'Transcript watcher stopped');
        }

        this.viewerActivity.close();
        this.viewerSync.close();
        if (this.syncClient) {
          this.syncClient.stop();
          this.syncClient = null;
          logger.info('SYNC_CLIENT', 'Sync pull loop stopped');
        }

        writeCleanShutdownSentinel();
        captureEvent('worker_stopped', {
          uptime_seconds: getUptimeSeconds(this.startTime),
          shutdown_reason: reason,
        });
        await shutdownTelemetry();
      },
      performGracefulShutdown: () => performGracefulShutdown({
        server: this.server.getHttpServer(),
        sessionManager: this.sessionManager,
        mcpClient: this.mcpClient,
        contextReader: { close: closeContextReadWorker },
        dbManager: this.dbManager,
        chromaMcpManager: this.chromaMcpManager || undefined
      }),
      gracefulDeadlineMs: getPlatformTimeout(10000),
      restartHandoff: {
        port: getWorkerPort(),
        portFreeTimeoutMs: getPlatformTimeout(5000),
        // Resolve the highest complete installed version, cache before marketplace on ties.
        resolveSuccessorScript: () => resolveWorkerScriptPath() ?? __filename,
        waitForPortFree,
        removePidFile: () => removePidFileIfOwner(process.pid),
        spawnDaemon,
      },
    });
  }

  broadcastProcessingStatus(): void {
    const queueDepth = this.sessionManager.getTotalQueueDepth();
    if (queueDepth === this.lastBroadcastQueueDepth) return;
    this.lastBroadcastQueueDepth = queueDepth;
    const isProcessing = queueDepth > 0;

    logger.debug('WORKER', 'Broadcasting processing status', {
      isProcessing,
      queueDepth,
      activeSessions: this.sessionManager.getActiveSessionCount()
    });

    this.sseBroadcaster.broadcast({
      type: 'processing_status',
      isProcessing,
      queueDepth
    });
  }

  recordAiInteraction(result: { success: boolean; error?: string; provider: string }): void {
    this.lastAiInteraction = {
      timestamp: Date.now(),
      success: result.success,
      provider: result.provider,
      ...(result.error ? { error: result.error } : {}),
    };
  }
}

export async function ensureWorkerStarted(port: number, waitWhileInitializing = false): Promise<WorkerStartResult> {
  // The detached daemon uses its own cwd, so relative overrides must be
  // resolved while we are still in the invoking process's directory.
  const script = path.resolve(resolveWorkerScriptPath() ?? __filename);
  if (!waitWhileInitializing) return ensureWorkerStartedShared(port, script);
  return ensureWorkerStartedShared(port, script, {
    waitWhileInitializing: true,
    onProgress: message => console.error(message),
  });
}

export type ParsedWorkerCommand = {
  command: string | undefined;
  args: string[];
};

export function parseWorkerServiceCommand(argv: string[]): ParsedWorkerCommand {
  const [rawCommand, maybeSubCommand, ...rest] = argv;

  if (rawCommand === 'server') {
    return {
      command: maybeSubCommand === 'api-key' ? 'server-api-key' : 'server-help',
      args: rest,
    };
  }

  if (rawCommand === 'worker') {
    const workerAliases = new Set(['start', 'stop', 'restart', 'status']);
    return {
      command: maybeSubCommand && workerAliases.has(maybeSubCommand) ? maybeSubCommand : 'worker-help',
      args: rest,
    };
  }

  return {
    command: rawCommand,
    args: maybeSubCommand === undefined ? [] : [maybeSubCommand, ...rest],
  };
}

function printServerCommandHelp(): never {
  console.error('Usage: worker-service server <command>');
  console.error('Commands: api-key create|list|revoke');
  process.exit(1);
}

function printWorkerAliasHelp(): never {
  console.error('Usage: worker-service worker start|stop|restart|status');
  process.exit(1);
}

function printWorkerServiceUsage(): void {
  console.error('Usage: worker-service <command>');
  console.error('Commands: start, stop, restart, status, hook <platform> <event>, worker <command>, server <command>,');
  console.error('  adopt, project, transcript, generate, clean, cleanup, cursor, memory, kimi, devin, antigravity-cli,');
  console.error('  --daemon, --version, --help');
}

function parseServerApiKeyOptions(args: string[]): Record<string, string | null> {
  const options: Record<string, string | null> = {};
  for (let i = 0; i < args.length; i++) {
    const item = args[i];
    if (!item.startsWith('--')) {
      continue;
    }
    const equals = item.indexOf('=');
    if (equals !== -1) {
      options[item.slice(2, equals)] = item.slice(equals + 1) || null;
      continue;
    }
    const key = item.slice(2);
    const next = args[i + 1];
    if (!next || next.startsWith('--')) {
      options[key] = null;
      continue;
    }
    options[key] = next;
    i++;
  }
  return options;
}

function requireServerApiKeyOptionValues(options: Record<string, string | null>, usage: string): Record<string, string> {
  for (const [key, value] of Object.entries(options)) {
    if (value === null) {
      console.error(`--${key} requires a value`);
      console.error(usage);
      process.exit(1);
    }
  }
  return options as Record<string, string>;
}

function parseServerApiKeyScopes(options: Record<string, string>): string[] {
  const scopeFlag = options.scope ?? options.scopes;
  return scopeFlag
    ? scopeFlag.split(',').map(scope => scope.trim()).filter(Boolean)
    : [...DEFAULT_LOCAL_API_KEY_SCOPES];
}

function openServerCommandDatabase(): Database {
  ensurePrivateDir(DATA_DIR);
  return openConfiguredSqliteDatabase(DB_PATH, { create: true, readwrite: true });
}

function runServerApiKeyCli(args: string[]): never {
  const subCommand = args[0];
  const options = parseServerApiKeyOptions(args.slice(1));
  const db = openServerCommandDatabase();

  try {
    if (subCommand === 'create') {
      const values = requireServerApiKeyOptionValues(options, 'Usage: worker-service server api-key create [--name <name>] [--team <id>] [--project <id>] [--scope <a,b>]');
      const scopes = parseServerApiKeyScopes(values);
      const created = createServerApiKey(db, {
        name: values.name ?? 'server-api-key',
        teamId: values.team ?? null,
        projectId: values.project ?? null,
        scopes,
      });
      console.log(JSON.stringify({
        id: created.record.id,
        key: created.rawKey,
        name: created.record.name,
        teamId: created.record.teamId,
        projectId: created.record.projectId,
        scopes: created.record.scopes,
      }, null, 2));
      process.exit(0);
    }

    if (subCommand === 'list') {
      console.log(JSON.stringify(listServerApiKeys(db).map(key => ({
        id: key.id,
        name: key.name,
        prefix: key.prefix,
        teamId: key.teamId,
        projectId: key.projectId,
        scopes: key.scopes,
        status: key.status,
        lastUsedAtEpoch: key.lastUsedAtEpoch,
        expiresAtEpoch: key.expiresAtEpoch,
        createdAtEpoch: key.createdAtEpoch,
      })), null, 2));
      process.exit(0);
    }

    if (subCommand === 'revoke') {
      const id = args[1];
      if (!id) {
        console.error('Usage: worker-service server api-key revoke <id>');
        process.exit(1);
      }
      const revoked = revokeServerApiKey(db, id);
      if (!revoked) {
        console.error(`API key not found: ${id}`);
        process.exit(1);
      }
      console.log(JSON.stringify({ id: revoked.id, status: revoked.status }, null, 2));
      process.exit(0);
    }

    if (subCommand === 'migrate-scopes') {
      const id = args[1] && !args[1].startsWith('--') ? args[1] : undefined;
      if (!id) {
        console.error('Usage: worker-service server api-key migrate-scopes <id> [--scope a,b]');
        process.exit(1);
      }
      const scopes = parseServerApiKeyScopes(requireServerApiKeyOptionValues(options, 'Usage: worker-service server api-key migrate-scopes <id> [--scope a,b]'));
      const updated = migrateServerApiKeyScopes(db, id, scopes);
      if (!updated) {
        console.error(`API key not found: ${id}`);
        process.exit(1);
      }
      console.log(JSON.stringify({ id: updated.id, scopes: updated.scopes, status: 'scopes-migrated' }, null, 2));
      process.exit(0);
    }

    console.error(`Unknown server api-key subcommand: ${subCommand ?? '(none)'}`);
    console.error('Usage: worker-service server api-key create|list|revoke|migrate-scopes');
    process.exit(1);
  } finally {
    db.close();
  }
}

function installDaemonErrorHandlers(): void {
  process.on('unhandledRejection', (reason) => {
    logger.error('SYSTEM', 'Unhandled rejection in daemon', {
      reason: reason instanceof Error ? reason.message : String(reason)
    });
  });
  process.on('uncaughtException', (error) => {
    logger.error('SYSTEM', 'Uncaught exception in daemon', {}, error as Error);
  });
}

function rejectUnknownCliFlags(args: string[], usage: string, booleanFlags: string[], valueFlags: string[] = []): void {
  for (const arg of args) {
    if (!arg.startsWith('--') || booleanFlags.includes(arg)) continue;
    if (valueFlags.some(flag => arg === flag || arg.startsWith(`${flag}=`))) continue;
    console.error(`Unknown argument: ${arg}`);
    console.error(usage);
    process.exit(1);
  }
}

async function main() {
  if (process.argv[2] === EMBEDDER_COMMAND) {
    await runEmbedderProcess();
    return;
  }
  const { command, args: commandArgs } = parseWorkerServiceCommand(process.argv.slice(2));
  if (command === 'snapshot-stream') {
    try {
      const { streamSnapshot } = await import('./infrastructure/snapshot-stream.js');
      await streamSnapshot(commandArgs[0], commandArgs[1], commandArgs[2]);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  }
  // Load the bundle without binding a port or depending on a running worker.
  if (command === '--version') {
    console.log(packageVersion);
    return;
  }

  const hookInitiatedCommands = ['start', 'hook', 'restart', '--daemon'];
  if ((command === undefined || hookInitiatedCommands.includes(command)) && isPluginDisabledInClaudeSettings()) {
    logger.info('SYSTEM', 'Worker not starting: memindex is disabled in Claude settings (enabledPlugins["memindex@memindex"] === false). Re-enable the plugin to resume memory capture.', {
      command: command ?? '(none)',
      configDir: process.env.CLAUDE_CONFIG_DIR || '~/.claude',
    });
    process.exit(0);
  }

  if (command === 'snapshot') {
    try {
      const snapshots = new SnapshotService();
      if (commandArgs.length === 0) {
        const result = await snapshots.takeSnapshotAsync();
        console.log(`Snapshot saved: ${result.path}`);
      } else if (commandArgs[0] === 'list' && commandArgs.length === 1) {
        const files = snapshots.list();
        console.log(files.length ? files.map(file => file.path).join('\n') : 'No local snapshots yet.');
      } else if (commandArgs[0] === 'restore' && commandArgs.length === 2) {
        const result = snapshots.restore(commandArgs[1]);
        console.log(`Memory restored: ${result.path}`);
        if (result.previousPath) console.log(`Previous database kept: ${result.previousPath}`);
      } else {
        throw new Error('Usage: memindex snapshot [list|restore <file-or-latest>]');
      }
      process.exit(0);
    } catch (error) {
      if (error instanceof SnapshotSkippedError) {
        console.log(error.message);
        process.exit(0);
      }
      console.error(`Snapshot command stopped: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }

  // Recording hooks must enqueue before any local network validation.
  let port: number;
  try {
    port = command === 'hook' ? 0 : getWorkerPort();
  } catch (error) {
    if (!(error instanceof InvalidWorkerPortError)) throw error;
    if (command === 'start') {
      exitWithStatus('error', error.message);
    }
    console.error(error.message);
    process.exit(command === undefined || command === '--daemon' ? WORKER_BOOT_FAILED_EXIT_CODE : 1);
  }

  function exitWithStatus(status: 'ready' | 'error', message?: string): never {
    const output = process.env.MEMINDEX_CODEX_HOOK === '1'
      ? buildCodexSessionStartOutput(status, message)
      : buildStatusOutput(status, message);
    console.log(JSON.stringify(output));
    process.exit(0);
  }

  switch (command) {
    case 'start': {
      if (resolveRuntimeContext().runtime === 'server') {
        exitWithStatus('ready');
      }
      const result = await ensureWorkerStarted(port, process.argv.includes('--wait-for-ready'));
      if (result === 'dead') {
        const bootFailure = getLastWorkerBootFailure();
        exitWithStatus(
          'error',
          bootFailure ? `Failed to start worker: ${bootFailure}` : 'Failed to start worker'
        );
      } else {
        exitWithStatus('ready', result === 'warming' ? 'Worker started; still warming up' : undefined);
      }
      break;
    }

    case 'stop': {
      const stoppedPid = await getCurrentWorkerPid(port, 2000);
      await httpShutdown(port);
      const freed = await waitForPortFree(port, getPlatformTimeout(15000));
      if (!freed) {
        logger.warn('SYSTEM', 'Port did not free up after shutdown', { port });
      }
      removePidFileIfOwner(stoppedPid);
      logger.info('SYSTEM', 'Worker stopped successfully');
      process.exit(0);
      break;
    }

    case 'restart': {
      logger.info('SYSTEM', 'Restarting worker');
      const strayStop = { portFreeTimeoutMs: getPlatformTimeout(15000) };
      const foreign = await stopForeignWorker(port, DATA_DIR, strayStop);
      if (foreign.foreign) {
        if (!foreign.stopped) {
          console.error(foreign.reason === 'not-temporary'
            ? `Port ${port} is held by a worker (pid ${foreign.pid ?? 'unknown'}) writing to ${foreign.dataDir}, not ${DATA_DIR}. `
              + `Restart left it running. If that is your data folder, set MEMINDEX_DATA_DIR=${foreign.dataDir} and run restart again; otherwise stop that pid first.`
            : `A worker for another data folder (${foreign.dataDir}, pid ${foreign.pid ?? 'unknown'}) holds port ${port} and could not be stopped.`);
          process.exit(1);
        }
        console.log(`Stopped a foreign worker (pid ${foreign.pid}) that was writing to ${foreign.dataDir}`);
      }
      const oldPid = foreign.foreign ? foreign.pid : await getCurrentWorkerPid(port, 2000);
      const shutdownAccepted = foreign.foreign ? false : await httpShutdown(port, 'restart');
      if (!foreign.foreign && !shutdownAccepted && oldPid !== null) {
        const stale = await stopStaleUnlabelledWorker(port, packageVersion, strayStop);
        if (stale.stale) {
          if (!stale.stopped) {
            console.error(`An older worker (pid ${stale.pid ?? 'unknown'}, version ${stale.version}) refused to shut down and could not be stopped; it still holds port ${port}.`);
            process.exit(1);
          }
          console.log(`Stopped an older worker (pid ${stale.pid}, version ${stale.version}) that refused to shut down`);
        }
      }

      let handoffDetail = '';
      let handoffSawLiveWorker = false;
      if (oldPid !== null && shutdownAccepted) {
        const handoff = await verifyRestartedWorker(port, oldPid, packageVersion, getPlatformTimeout(30000));
        if (handoff.ok) {
          console.log(`Worker restart verified (pid: ${handoff.pid}, version: ${handoff.version})`);
          logger.info('SYSTEM', 'Worker restart verified', { pid: handoff.pid, version: handoff.version });
          process.exit(0);
        }
        handoffDetail = `; handoff attempt: ${handoff.lastObserved}`;
        handoffSawLiveWorker = handoff.lastPollSawHealth;
        logger.warn('SYSTEM', 'Self-replacing worker handoff did not verify in time — falling back to CLI spawn', {
          oldPid,
          lastObserved: handoff.lastObserved,
        });
      }

      const resolved = await resolveWorkerPortForBind(port, probePortBind);
      port = resolved.port;
      const restartFreed = handoffSawLiveWorker
        ? false
        : await waitForPortFree(port, getPlatformTimeout(15000));
      // Resolve the highest complete installed version, cache before marketplace on ties.
      const restartScript = resolveWorkerScriptPath() ?? __filename;
      let spawnedScript = 'none (port still bound — nothing spawned)';
      let spawnLockHeld = false;
      if (restartFreed) {
        removePidFileIfOwner(oldPid);
        spawnLockHeld = acquireSpawnLock();
      } else {
        logger.warn('SYSTEM', 'Port still bound entering restart fallback — verifying current port owner instead of spawning', { port, portWaitSkipped: handoffSawLiveWorker });
      }
      try {
        if (spawnLockHeld) {
          const restartPid = spawnDaemon(restartScript, port);
          if (restartPid === undefined) {
            console.error('Failed to spawn worker daemon during restart.');
            releaseSpawnLock();
            process.exit(1);
          }
          spawnedScript = restartScript;
          logger.info('SYSTEM', 'Worker restart spawned (CLI fallback)', { pid: restartPid, script: restartScript });
          await waitForHealth(port, getPlatformTimeout(15000));
        } else if (restartFreed) {
          spawnedScript = 'none (another launcher holds the spawn lock)';
          logger.info('SYSTEM', 'Another launcher holds the spawn lock — skipping CLI restart spawn and verifying its worker');
        }
      } finally {
        if (spawnLockHeld) releaseSpawnLock();
      }
      const verification = await verifyRestartedWorker(port, oldPid, packageVersion, getPlatformTimeout(30000));
      if (!verification.ok) {
        console.error(`Worker restart verification failed (old pid: ${oldPid ?? 'none'}, expected version: ${packageVersion}, spawned script: ${spawnedScript}); ${verification.lastObserved}${handoffDetail}`);
        process.exit(1);
      }
      console.log(`Worker restart verified (pid: ${verification.pid}, version: ${verification.version})`);
      logger.info('SYSTEM', 'Worker restart verified', { pid: verification.pid, version: verification.version });
      process.exit(0);
      break;
    }

    case 'status': {
      const health = await fetchWorkerHealth(port, getPlatformTimeout(3000));
      if (health && typeof health.pid === 'number') {
        console.log('Worker is running');
        console.log(`  PID: ${health.pid}`);
        console.log(`  Port: ${port}`);
        const portNotice = windowsPortFallbackNotice(port);
        if (portNotice) console.log(`  ${portNotice}`);
        if (typeof health.version === 'string') {
          console.log(`  Version: ${health.version}`);
        }
        if (typeof health.uptime === 'number') {
          console.log(`  Uptime: ${health.uptime}s`);
        }
        if (typeof health.workerPath === 'string') {
          console.log(`  Worker path: ${health.workerPath}`);
          // A remote worker's filesystem cannot be compared with this installation.
          const localHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(getWorkerHost());
          const resolvedRoot = localHost ? resolvePluginRoot() : null;
          if (resolvedRoot && isWorkerScriptOutsideRoot(health.workerPath, resolvedRoot.root)) {
            console.log(`  Warning: the worker is running from outside the resolved plugin root (${resolvedRoot.root}) — \`memindex restart\` boots the resolved install instead.`);
          }
        }
        const dependencyHint = formatDependencyHealthHint(health);
        if (dependencyHint) {
          console.log(dependencyHint);
        }
        process.exit(0);
      }
      if (await isPortInUse(port)) {
        console.log(`Worker port ${port} is in use but health is unreachable (worker may be wedged or still booting)`);
        process.exit(0);
      }
      console.log('Worker is not running');
      process.exit(0);
      break;
    }

    case 'server-api-key': {
      const apiKeyCommand = commandArgs[0];
      if (apiKeyCommand === 'create' || apiKeyCommand === 'list' || apiKeyCommand === 'revoke') {
        runServerApiKeyCli(commandArgs);
      }
      if (apiKeyCommand === 'migrate-scopes') {
        runServerApiKeyCli(commandArgs);
      }
      console.error(`Unknown server api-key subcommand: ${apiKeyCommand ?? '(none)'}`);
      console.error('Usage: worker-service server api-key create|list|revoke|migrate-scopes');
      process.exit(1);
      break;
    }

    case 'server-help': {
      printServerCommandHelp();
      break;
    }

    case 'worker-help': {
      printWorkerAliasHelp();
      break;
    }

    case 'cursor': {
      const subcommand = process.argv[3];
      const cursorResult = await handleCursorCommand(subcommand, process.argv.slice(4));
      process.exit(cursorResult);
      break;
    }

    case 'memory': {
      const subcommand = process.argv[3];
      const memoryResult = await runMemoryCommand(subcommand, process.argv.slice(4));
      process.exit(memoryResult);
      break;
    }

    case 'grok': {
      process.exit(await handleGrokCommand(process.argv[3], process.argv.slice(4)));
      break;
    }

    case 'kimi': {
      const kimiSubcommand = process.argv[3];
      const kimiResult = await handleKimiCommand(kimiSubcommand, process.argv.slice(4));
      process.exit(kimiResult);
      break;
    }

    case 'copilot-cli': {
      const copilotResult = await handleCopilotCliCommand(process.argv[3], process.argv.slice(4));
      process.exit(copilotResult);
      break;
    }

    case 'devin': {
      const { handleDevinCommand } = await import('./integrations/DevinHooksInstaller.js');
      process.exit(await handleDevinCommand(process.argv[3], process.argv.slice(4)));
      break;
    }

    case 'muse': {
      const museResult = await handleMuseCommand(process.argv[3], process.argv.slice(4));
      process.exit(museResult);
      break;
    }

    case 'antigravity-cli': {
      const antigravitySubcommand = process.argv[3];
      const antigravityResult = await handleAntigravityCliCommand(antigravitySubcommand, process.argv.slice(4));
      process.exit(antigravityResult);
      break;
    }

    case 'hook': {
      const platform = process.argv[3];
      const event = process.argv[4];
      if (!platform || !event) {
        console.error('Usage: memindex hook <platform> <event>');
        console.error('Platforms: claude-code, codex, cursor, grok, kimi, devin, muse, copilot-cli, windsurf, antigravity-cli, raw');
        console.error('Events: context, session-init, observation, summarize, user-message');
        process.exit(1);
      }

      const { restoreHookOriginalCwd } = await import('../cli/hook-original-cwd.js');
      restoreHookOriginalCwd();
      const { hookCommand } = await import('../cli/hook-command.js');
      await hookCommand(platform, event);
      break;
    }

    case 'generate': {
      const dryRun = process.argv.includes('--dry-run');
      const { generateClaudeMd } = await import('../cli/claude-md-commands.js');
      const result = await generateClaudeMd(dryRun);
      process.exit(result);
      break;
    }

    case 'clean': {
      const dryRun = process.argv.includes('--dry-run');
      const { cleanClaudeMd } = await import('../cli/claude-md-commands.js');
      const result = await cleanClaudeMd(dryRun);
      process.exit(result);
      break;
    }

    case 'transcript': {
      const { runTranscriptCommand } = await import('./transcripts/cli.js');
      const exitCode = await runTranscriptCommand(commandArgs[0], commandArgs.slice(1));
      process.exit(exitCode);
      break;
    }

    case 'adopt': {
      rejectUnknownCliFlags(commandArgs, 'Usage: adopt [--dry-run] [--branch <branch>] [--cwd <path>]', ['--dry-run'], ['--branch', '--cwd']);
      const dryRun = process.argv.includes('--dry-run');
      const branchValue = cliFlagValue(process.argv, '--branch');
      if (branchValue === null) {
        console.error('Usage: adopt [--dry-run] [--branch <branch>] [--cwd <path>]');
        process.exit(1);
      }
      const onlyBranch = branchValue;
      const cwdValue = cliFlagValue(process.argv, '--cwd');
      if (cwdValue === null) {
        console.error('Usage: adopt [--dry-run] [--branch <branch>] [--cwd <path>]');
        process.exit(1);
      }
      const repoPath = cwdValue ?? process.cwd();

      const result = await adoptMergedWorktrees({ repoPath, dryRun, onlyBranch });

      const tag = result.dryRun ? '(dry-run)' : '(applied)';
      console.log(`\nWorktree adoption ${tag}`);
      console.log(`  Parent project:       ${result.parentProject || '(unknown)'}`);
      console.log(`  Repo:                 ${result.repoPath}`);
      console.log(`  Worktrees scanned:    ${result.scannedWorktrees}`);
      console.log(`  Merged branches:      ${result.mergedBranches.join(', ') || '(none)'}`);
      console.log(`  Orphaned worktrees:   ${result.orphanedWorktrees.join(', ') || '(none)'}`);
      console.log(`  Observations adopted: ${result.adoptedObservations}`);
      console.log(`  Summaries adopted:    ${result.adoptedSummaries}`);
      console.log(`  Chroma docs updated:  ${result.chromaUpdates}`);
      if (result.chromaFailed > 0) {
        console.log(`  Chroma sync failures: ${result.chromaFailed} (will retry on next run)`);
      }
      for (const err of result.errors) {
        console.log(`  ! ${err.worktree}: ${err.error}`);
      }
      process.exit(0);
    }

    case 'projects':
    case 'project': {
      const subcommand = process.argv[3];
      if (subcommand === 'move') {
        try {
          const { planPath, apply } = parseProjectMoveApplyArgs(process.argv.slice(4));
          const moved = await runProjectMoveSessionsCommand({ planPath, apply });
          console.log(formatProjectSessionMoveResult(moved));
          process.exit(0);
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          process.exit(1);
        }
      }
      rejectUnknownCliFlags(commandArgs, 'Usage: project merge <from> <into> [--dry-run]', ['--dry-run']);
      const [projectSubcommand, from, into] = process.argv.slice(3).filter(arg => !arg.startsWith('--'));
      if (projectSubcommand !== 'merge' || !from || !into) {
        console.error('Usage: project merge <from> <into> [--dry-run] | projects move --plan <plan.json> [--apply]');
        process.exit(1);
      }
      const merge = await runProjectMergeCommand({ from, into, dryRun: process.argv.includes('--dry-run') });
      console.log(`\nProject merge ${merge.dryRun ? '(dry-run, no changes made)' : '(applied)'}${merge.ranIn === 'worker' ? ' by the running worker' : ''}`);
      console.log(`  From:                 ${merge.from}`);
      console.log(`  Into:                 ${merge.into}`);
      console.log(`  Observations merged:  ${merge.mergedObservations}`);
      console.log(`  Summaries merged:     ${merge.mergedSummaries}`);
      console.log(`  Chroma docs updated:  ${merge.chromaUpdates}`);
      if (merge.chromaFailed > 0) {
        console.log(`  Chroma sync failures: ${merge.chromaFailed} (run the command again to retry)`);
      }
      process.exit(0);
    }

    case 'import': {
      const { parseArgs } = await import('node:util');
      let importArgs: { from?: string; dryRun: boolean };
      try {
        const { values } = parseArgs({
          args: process.argv.slice(3),
          options: { from: { type: 'string' }, 'dry-run': { type: 'boolean' } },
          strict: true,
          allowPositionals: false,
        });
        importArgs = { from: values.from, dryRun: values['dry-run'] === true };
      } catch {
        console.error('Usage: memindex import --from <file> [--dry-run]');
        process.exit(1);
      }
      const { runExistingMemoryImportCommand } = await import('./import/memory-import.js');
      const { formatImportReport } = await import('./import/import-report.js');
      const { ImportSourceError } = await import('./import/import-payload.js');
      try {
        const result = await runExistingMemoryImportCommand(importArgs);
        for (const line of formatImportReport(result)) console.log(line);
        process.exit(0);
      } catch (error) {
        if (error instanceof ImportSourceError) {
          console.error(error.message);
        } else {
          console.error(`The import stopped: ${error instanceof Error ? error.message : String(error)}`);
        }
        process.exit(1);
      }
    }

    case 'export': {
      const { parseArgs } = await import('node:util');
      let exportArgs: { project?: string; out?: string };
      try {
        const { values } = parseArgs({
          args: process.argv.slice(3),
          options: { project: { type: 'string' }, out: { type: 'string' } },
          strict: true,
          allowPositionals: false,
        });
        exportArgs = { project: values.project, out: values.out };
      } catch {
        console.error('Usage: memindex export [--project <name>] [--out <file>]');
        process.exit(1);
      }
      const { runMemoryExportCommand, formatExportReport } = await import('./import/export-command.js');
      const { defaultExportFileName, ExportSourceError } = await import('./import/memory-export.js');
      try {
        const result = await runMemoryExportCommand({
          project: exportArgs.project,
          out: exportArgs.out ?? defaultExportFileName(exportArgs.project),
        });
        const print = result.out === '-' ? console.error : console.log;
        for (const line of formatExportReport(result)) print(line);
        process.exit(0);
      } catch (error) {
        if (error instanceof ExportSourceError) {
          console.error(error.message);
        } else {
          console.error(`The export stopped: ${error instanceof Error ? error.message : String(error)}`);
        }
        process.exit(1);
      }
    }

    case 'cleanup': {
      rejectUnknownCliFlags(commandArgs, 'Usage: cleanup [--dry-run]', ['--dry-run']);
      const dryRun = process.argv.includes('--dry-run');
      const counts = runOneTimeV12_4_3Cleanup(undefined, { dryRun });
      const tag = dryRun ? '(dry-run, no changes made)' : '(applied)';
      console.log(`\nv12.4.3 cleanup ${tag}`);
      if (counts) {
        console.log(`  Observer sessions:        ${counts.observerSessions}`);
        console.log(`  Observer cascade rows:    ${counts.observerCascadeRows}`);
        console.log(`  Stuck pending_messages:   ${counts.stuckPendingMessages}`);
      } else if (dryRun) {
        console.log('  Scan failed — see worker log for details.');
      } else {
        console.log('  Already applied (marker present) or skipped.');
      }
      process.exit(0);
    }

    case '--help':
    case '-h': {
      printWorkerServiceUsage();
      process.exit(0);
    }

    case undefined:
    case '--daemon': {
      pinDaemonWorkingDirectory();

      if (isStandbyBoot()) {
        delete process.env[WORKER_STANDBY_ENV];
        installDaemonErrorHandlers();
        const standby = new WorkerService();
        standby.startStandby().catch(async (error) => {
          logger.failure('SYSTEM', 'The updated worker could not start; the running worker keeps serving', {}, error as Error);
          clearStandbyRecord(process.pid);
          process.exit(WORKER_BOOT_FAILED_EXIT_CODE);
        });
        break;
      }

      const resolved = await resolveWorkerPortForBind(port, probePortBind);
      port = resolved.port;
      const bind = resolved.bind;
      if (bind.occupancy === 'unbindable') {
        try {
          ensurePrivateDir(DATA_DIR);
          writeFileSync(path.join(DATA_DIR, 'CAPTURE_BROKEN'), `Worker port ${port} cannot be bound (${bind.bindErrorCode}). ${UNBINDABLE_PORT_REMEDIATION}.\n`);
        } catch { }
        logger.failure('SYSTEM', 'Worker port cannot be bound — not a duplicate; fix the port or host setting', {
          port,
          host: getWorkerHost(),
          code: bind.bindErrorCode,
          fix: UNBINDABLE_PORT_REMEDIATION,
        });
        captureEvent('worker_start_failed', { outcome: 'dead', error_category: 'port_unbindable' });
        await shutdownTelemetry();
        process.exit(WORKER_BOOT_FAILED_EXIT_CODE);
      }

      if (await isPortInUse(port)) {
        if (await waitForHealth(port, getPlatformTimeout(HOOK_TIMEOUTS.HEALTH_CHECK))) {
          logger.info('SYSTEM', 'Worker already running (health verified), refusing to start duplicate', { port });
          process.exit(0);
        }
        const reclaim = await reclaimGhostListeningPort(port);
        if (reclaim.reclaimed) {
          logger.info('SYSTEM', 'Reclaimed the worker port (wedged or dead-owner ghost listener) — starting anyway', {
            port,
            killedPids: reclaim.killedPids,
          });
        } else {
          logger.info('SYSTEM', 'Port already in use, refusing to start duplicate', {
            port,
            reclaimReason: reclaim.reason,
          });
          process.exit(0);
        }
      }

      const existingPidInfo = readPidFile();
      if (verifyWorkerPidFileOwnership(existingPidInfo)) {
        logger.info('SYSTEM', 'Worker already running (PID alive), refusing to start duplicate', {
          existingPid: existingPidInfo.pid,
          existingPort: existingPidInfo.port,
          startedAt: existingPidInfo.startedAt
        });
        process.exit(0);
      }

      installDaemonErrorHandlers();

      const worker = new WorkerService();
      worker.start().catch(async (error) => {
        const isPortConflict = error instanceof Error && (
          (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ||
          /port.*in use|address.*in use/i.test(error.message)
        );
        if (isPortConflict && await waitForHealth(port, 3000)) {
          logger.info('SYSTEM', 'Duplicate daemon exiting — another worker already claimed port', { port });
          process.exit(0);
        }
        logger.failure('SYSTEM', 'Worker failed to start', {}, error as Error);
        removePidFileIfOwner(process.pid);
        process.exit(WORKER_BOOT_FAILED_EXIT_CODE);
      });
      break;
    }
    default: {
      console.error(`Unknown command: ${command}`);
      printWorkerServiceUsage();
      process.exit(1);
    }
  }
}

export interface WorkerHealthSnapshot {
  status?: unknown;
  pid?: unknown;
  version?: unknown;
  uptime?: unknown;
  workerPath?: unknown;
  dependencies?: DependencyHealthSnapshot;
}

export function formatDependencyHealthHint(health: WorkerHealthSnapshot): string | null {
  const dependencies = health.dependencies;
  if (!dependencies?.degraded || dependencies.statuses.length === 0) {
    return null;
  }

  const labels = dependencies.statuses.map(status => {
    if (status.dependency === 'claude_cli' && status.kind === 'setup_required') {
      return 'Claude CLI setup required';
    }
    if (status.dependency === 'codex_cli' && status.kind === 'setup_required') {
      return 'Codex CLI setup required';
    }
    if (status.dependency === 'uvx' && status.kind === 'vector_search_unavailable') {
      return 'uvx unavailable for vector search';
    }
    if (status.dependency === 'chroma' && status.kind === 'vector_search_unavailable') {
      return 'Chroma unavailable for vector search';
    }
    return `${status.dependency}: ${status.kind}`;
  });

  return `  Dependencies: degraded (${labels.join(', ')}). Run npx memindex doctor or open Settings for remediation.`;
}

async function fetchWorkerHealth(port: number, timeoutMs: number): Promise<WorkerHealthSnapshot | null> {
  try {
    const baseUrl = `http://${formatHostForUrl(getWorkerHost())}:${port}`;
    const verified = await verifyWorkerIdentity(baseUrl, { timeoutMs });
    const response = await fetchWithTimeout(`${baseUrl}/api/health`, verified ? withWorkerAuth({}) : {}, timeoutMs);
    return await response.json() as WorkerHealthSnapshot;
  } catch {
    return null;
  }
}

const isMainModule = typeof require !== 'undefined' && typeof module !== 'undefined'
  ? require.main === module || !module.parent || process.env.MEMINDEX_MANAGED === 'true'
  : (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href)
    || process.argv[1]?.endsWith('worker-service')
    || process.argv[1]?.endsWith('worker-service.cjs')
    || process.argv[1]?.replaceAll('\\', '/') === __filename?.replaceAll('\\', '/');

if (isMainModule) {
  main().catch((error) => {
    if (isHookStdoutClosed(error)) {
      logger.debug('SYSTEM', 'Hook output not delivered: session already closed');
      process.exit(0);
    }
    logger.error('SYSTEM', 'Fatal error in main', {}, error instanceof Error ? error : undefined);
    const { command } = parseWorkerServiceCommand(process.argv.slice(2));
    const isDaemonBoot = command === undefined || command === '--daemon';
    if (command === 'project') console.error(`Project merge failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(isDaemonBoot ? WORKER_BOOT_FAILED_EXIT_CODE : command === 'project' ? 1 : 0);
  });
}
