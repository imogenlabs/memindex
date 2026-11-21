// Exercise initialization itself: terminal handlers must follow the late routes,
// and a failed start must still return JSON without Express's default HTML page.
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { Server as HttpServer } from 'node:http';
import { WorkerService } from '../../src/services/worker-service.js';
import { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { DATA_DIR } from '../../src/shared/paths.js';
import { getOrCreateWorkerSecret, WORKER_SECRET_HEADER } from '../../src/shared/worker-auth.js';
import * as contextRead from '../../src/services/context/ContextReadWorkerClient.js';
import { SnapshotService } from '../../src/services/infrastructure/SnapshotService.js';
import * as preflight from '../../src/services/worker/dependency-preflight.js';
import * as provisioning from '../../src/services/worker/tree-sitter-cli-provisioning.js';
import * as processManager from '../../src/services/infrastructure/ProcessManager.js';
import * as cleanup from '../../src/services/infrastructure/CleanupV12_4_3.js';
import * as fts from '../../src/services/infrastructure/FtsMaintenance.js';
import * as adoption from '../../src/services/infrastructure/WorktreeAdoption.js';
import * as graceful from '../../src/services/infrastructure/GracefulShutdown.js';
import { logger } from '../../src/utils/logger.js';

// tests/preload.ts isolates DATA_DIR before imports; no existing memory store is used.
let worker: any;
let http: HttpServer | undefined;
let origin: string;
let headers: Record<string, string>;
let reader: contextRead.ContextReadWorkerClient;

beforeEach(async () => {
  const settings = {
    ...SettingsDefaultsManager.getAllDefaults(),
    MEMINDEX_CHROMA_ENABLED: 'false',
    MEMINDEX_BRANCH_MEMORY_ENABLED: 'false',
    MEMINDEX_CLOUD_SYNC_TOKEN: '',
    MEMINDEX_MEMORY_WATCH_ROOTS: '',
  };
  spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue(settings);
  for (const level of ['info', 'warn', 'error'] as const) spyOn(logger, level).mockImplementation(() => {});
  const seed = new DatabaseManager();
  await seed.initialize();
  await seed.close();
  spyOn(WorkerService.prototype as any, 'registerSignalHandlers').mockImplementation(() => {});
  spyOn(preflight, 'runWorkerDependencyPreflight').mockResolvedValue({ degraded: false, statuses: [] });
  spyOn(provisioning, 'provisionTreeSitterCliForPluginRoot').mockResolvedValue('no-package');
  spyOn(processManager, 'runOneTimeCwdRemap').mockImplementation(() => {});
  spyOn(cleanup, 'runOneTimeV12_4_3Cleanup').mockImplementation(() => {});
  spyOn(fts, 'scheduleOneTimeFtsBloatReclaim').mockImplementation(() => {});
  spyOn(adoption, 'adoptMergedWorktreesForAllKnownRepos').mockResolvedValue([]);
  spyOn(SnapshotService.prototype, 'start').mockImplementation(() => {});
  reader = new contextRead.ContextReadWorkerClient();
  spyOn(contextRead, 'getContextReadWorker').mockReturnValue(reader);
  worker = new WorkerService();
  spyOn(worker, 'startLogRetention').mockImplementation(() => {});
  spyOn(worker, 'startHookSpoolDrain').mockImplementation(() => {});
  spyOn(worker, 'startTranscriptWatcher').mockResolvedValue(undefined);
  spyOn(worker, 'runMcpSelfCheck').mockResolvedValue(undefined);
  spyOn(worker, 'startIdleExitMonitor').mockImplementation(() => {});
  spyOn(worker, 'replayPendingToolUses').mockImplementation(() => {});
  await new Promise<void>(resolve => { http = worker.server.app.listen(0, '127.0.0.1', resolve); });
  const address = http!.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  origin = `http://127.0.0.1:${address.port}`;
  headers = { [WORKER_SECRET_HEADER]: getOrCreateWorkerSecret(DATA_DIR) };
});

afterEach(async () => {
  spyOn(graceful, 'performGracefulShutdown').mockResolvedValue(undefined);
  if (worker) {
    await worker.shutdown('stop');
    await reader.close();
    await worker.dbManager.close();
  }
  if (http) await new Promise<void>((resolve, reject) => http!.close(error => error ? reject(error) : resolve()));
  http = undefined;
  worker = undefined;
  mock.restore();
});

async function expectJsonNotFound(path: string): Promise<void> {
  const response = await fetch(`${origin}${path}`, { headers });
  expect(response.status).toBe(404);
  expect(response.headers.get('content-type') ?? '').toContain('application/json');
  expect((await response.json() as { error?: string }).error).toBe('NotFound');
}

describe('worker terminal handlers', () => {
  it('serves late routes and answers unknown paths and bad bodies with JSON after initialization', async () => {
    await worker.initializeBackground();
    expect(worker.initializationCompleteFlag).toBe(true);
    expect(worker.server.routesFinalized).toBe(true);

    // This route is mounted by initializeBackground(), after the constructor.
    const sync = await fetch(`${origin}/api/sync/status`, { headers });
    expect(sync.status).toBe(200);
    expect(await sync.json()).toEqual({ configured: false });
    await expectJsonNotFound('/definitely-not-a-route');

    const malformed = await fetch(`${origin}/api/memory/save`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{"text": ',
    });
    expect(malformed.status).toBe(400);
    expect(malformed.headers.get('content-type') ?? '').toContain('application/json');
    const raw = await malformed.text();
    expect(JSON.parse(raw)).not.toHaveProperty('stack');
    expect(raw).not.toContain(process.cwd());
    expect(raw).not.toContain('node_modules');
  });

  it('installs JSON handlers when initialization fails while the API keeps its startup gate', async () => {
    spyOn(worker.dbManager, 'initialize').mockRejectedValue(new Error('disk I/O error'));
    await worker.initializeBackground();
    expect(worker.initializationCompleteFlag).toBe(false);
    expect(worker.server.routesFinalized).toBe(true);
    await expectJsonNotFound('/definitely-not-a-route');
    expect((await fetch(`${origin}/api/search?query=x`, { headers })).status).toBe(503);
  });
});
