import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Server } from '../../src/services/server/Server.js';
import { probeWorkerHealth } from '../../src/npx-cli/commands/doctor.js';
import { runningMeaningSearchCheck } from '../../src/npx-cli/commands/doctor-search.js';
import type { MeaningSearchStatus } from '../../src/services/sync/native-vector/embedder.js';
import { judgeWorkerDependencies } from '../../src/npx-cli/commands/doctor-note-writer.js';

describe('doctor worker rows agree', () => {
  let root: string;
  let server: Server;
  let port: number;
  let meaningSearch: MeaningSearchStatus;
  let statuses: Array<{ dependency: 'uvx'; kind: 'vector_search_unavailable'; message: string; recordedAtMs: number }>;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'doctor-agreement-'));
    statuses = [];
    meaningSearch = { state: 'loaded', modelLoaded: true, libraryAvailable: true };
    server = new Server({
      localWorkerDataDir: root,
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: async () => {},
      onRestart: async () => {},
      workerPath: join(root, 'installed', 'scripts', 'worker.cjs'),
      getMeaningSearchStatus: () => meaningSearch,
      getAiStatus: () => ({ provider: 'claude', authMethod: 'cli', lastInteraction: null }),
      getDependencyHealth: () => ({ degraded: statuses.length > 0, statuses }),
    });
    for (port = 39600; port <= 39699; port++) {
      try {
        await server.listen(port, '127.0.0.1');
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      }
    }
    throw new Error('No free isolated worker port');
  });

  afterEach(async () => {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });

  function dependencies(worker: Awaited<ReturnType<typeof probeWorkerHealth>>) {
    return judgeWorkerDependencies({
      bunVersion: '1.3.2', uvVersion: null, needsUv: false, treeSitterUsable: true,
      dataDir: root, dataDirWritable: true,
      workerReachable: worker.reachable, reportedByWorker: worker.dependencies,
    });
  }

  it('reads the authenticated dependency report from a healthy worker on a non-default port', async () => {
    const publicBody = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    expect(publicBody.dependencies).toBeUndefined();
    expect(publicBody.meaningSearch).toBeUndefined();
    const worker = await probeWorkerHealth('127.0.0.1', String(port), root, null);
    expect(worker.status).toBe('ok');
    expect(worker.detail).toContain(`healthy at http://127.0.0.1:${port}`);
    expect(worker.dependencies).toEqual([]);
    expect(dependencies(worker).detail).toContain('the worker reports nothing wrong');
    expect(dependencies(worker).detail).not.toContain('worker is not running');
  });

  it('passes on the running worker dependency problems', async () => {
    statuses.push({ dependency: 'uvx', kind: 'vector_search_unavailable', message: 'uvx is missing', recordedAtMs: 1 });
    const worker = await probeWorkerHealth('127.0.0.1', String(port), root, null);
    expect(worker.status).toBe('ok');
    expect(dependencies(worker)).toMatchObject({ status: 'warn' });
    expect(dependencies(worker).detail).toContain('PROBLEM: uvx: uvx is missing');
  });

  it('reports the model loaded in the actual running folder', async () => {
    const worker = await probeWorkerHealth('127.0.0.1', String(port), root, null);
    expect(worker.meaningSearch).toEqual({
      ...meaningSearch, pluginRoot: join(root, 'installed'),
    });
    expect(runningMeaningSearchCheck(worker.meaningSearch)).toMatchObject({
      name: 'Search by meaning', status: 'ok', detail: 'ready in the running worker',
    });
  });

  it('warns when the running folder has no model libraries', async () => {
    meaningSearch = { state: 'unavailable', modelLoaded: false, libraryAvailable: false };
    const worker = await probeWorkerHealth('127.0.0.1', String(port), root, null);
    const row = runningMeaningSearchCheck(worker.meaningSearch);
    expect(row).toMatchObject({ status: 'warn', required: false });
    expect(row.detail).toContain('running worker started from a folder without its search libraries');
    expect(row.detail).toContain(join(root, 'installed'));
    expect(row.detail).toContain('Fix: npx memindex restart');
    expect(row.detail).toContain('npx memindex repair');
  });

  it('warns when the libraries are present but the running model failed to load', async () => {
    meaningSearch = { state: 'unavailable', modelLoaded: false, libraryAvailable: true };
    const worker = await probeWorkerHealth('127.0.0.1', String(port), root, null);
    expect(runningMeaningSearchCheck(worker.meaningSearch)).toMatchObject({ status: 'warn' });
    expect(runningMeaningSearchCheck(worker.meaningSearch).detail).toContain('could not load its model');
  });

  it('reports the stopped worker consistently on the same non-default port', async () => {
    await server.close();
    const worker = await probeWorkerHealth('127.0.0.1', String(port), root, null);
    expect(worker).toMatchObject({ status: 'fail', reachable: false, dependencies: null });
    expect(worker.detail).toContain('no response');
    expect(dependencies(worker).detail).toContain('worker is not running');
  });
});
