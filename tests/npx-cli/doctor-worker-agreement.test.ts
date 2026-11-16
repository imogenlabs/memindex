import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Server } from '../../src/services/server/Server.js';
import { probeWorkerHealth } from '../../src/npx-cli/commands/doctor.js';
import { judgeWorkerDependencies } from '../../src/npx-cli/commands/doctor-note-writer.js';

describe('doctor worker rows agree', () => {
  let root: string;
  let server: Server;
  let port: number;
  let statuses: Array<{ dependency: 'uvx'; kind: 'vector_search_unavailable'; message: string; recordedAtMs: number }>;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'doctor-agreement-'));
    statuses = [];
    server = new Server({
      localWorkerDataDir: root,
      getInitializationComplete: () => true,
      getMcpReady: () => true,
      onShutdown: async () => {},
      onRestart: async () => {},
      workerPath: join(root, 'worker.cjs'),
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

  it('reports the stopped worker consistently on the same non-default port', async () => {
    await server.close();
    const worker = await probeWorkerHealth('127.0.0.1', String(port), root, null);
    expect(worker).toMatchObject({ status: 'fail', reachable: false, dependencies: null });
    expect(worker.detail).toContain('no response');
    expect(dependencies(worker).detail).toContain('worker is not running');
  });
});
