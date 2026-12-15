import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const originalFetch = globalThis.fetch;
const originalDataDir = process.env.MEMINDEX_DATA_DIR;
const originalNoMain = process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN;

describe('export-memories script', () => {
  let tempDir: string | undefined;
  const consoleSpies: ReturnType<typeof spyOn>[] = [];

  afterEach(() => {
    globalThis.fetch = originalFetch;

    if (originalDataDir === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = originalDataDir;
    }

    if (originalNoMain === undefined) {
      delete process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN;
    } else {
      process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = originalNoMain;
    }

    consoleSpies.splice(0).forEach(spy => spy.mockRestore());

    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
    tempDir = undefined;

    mock.restore();
  });

  it('loads settings from MEMINDEX_DATA_DIR and sends canonical memorySessionIds', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: '45678',
    }));

    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );

    let batchBody: unknown;
    let searchSignal: unknown;
    let batchSignal: unknown;
    const fetchMock = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:45678/api/search?')) {
        searchSignal = init?.signal;
        return new Response(JSON.stringify({
          observations: [
            { memory_session_id: 'memory-a' },
            { memory_session_id: 'memory-b' },
          ],
          sessions: [
            { memory_session_id: 'memory-a' },
          ],
          prompts: [],
        }), { status: 200 });
      }

      if (url === 'http://127.0.0.1:45678/api/sdk-sessions/batch') {
        batchSignal = init?.signal;
        batchBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify([
          { memory_session_id: 'memory-a' },
          { memory_session_id: 'memory-b' },
        ]), { status: 200 });
      }

      return new Response('unexpected url', { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');
    const outputFile = join(tempDir, 'export.json');

    await exportMemories('needle', outputFile, 'project-a');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(searchSignal).toBeInstanceOf(AbortSignal);
    expect(batchSignal).toBeInstanceOf(AbortSignal);
    expect(batchBody).toEqual({ memorySessionIds: ['memory-a', 'memory-b'] });
    expect(batchBody).not.toHaveProperty('sdkSessionIds');

    const exported = JSON.parse(readFileSync(outputFile, 'utf-8'));
    expect(exported.query).toBe('needle');
    expect(exported.project).toBe('project-a');
    expect(exported.totalSessions).toBe(2);
  });

  it('brackets an IPv6 worker host in the request URL', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_HOST: '::1',
      MEMINDEX_WORKER_PORT: '45678',
    }));

    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );

    const requested: string[] = [];
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return new Response('{}', { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', join(tempDir, 'export.json'))).rejects.toThrow();
    expect(requested[0]).toStartWith('http://[::1]:45678/api/search?');
  });

  it('rejects an invalid worker port before fetching', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: '45678abc',
    }));

    const fetchMock = mock(async () => new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', join(tempDir, 'export.json'))).rejects.toThrow(
      'Invalid MEMINDEX_WORKER_PORT',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an empty worker port with a clear configuration error', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: '',
    }));

    const fetchMock = mock(async () => new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', join(tempDir, 'export.json'))).rejects.toThrow(
      'Invalid MEMINDEX_WORKER_PORT in settings.json: missing',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a non-string worker port with a clear configuration error', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: 45678,
    }));

    const fetchMock = mock(async () => new Response('{}', { status: 200 }));
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', join(tempDir, 'export.json'))).rejects.toThrow(
      'Invalid MEMINDEX_WORKER_PORT in settings.json: missing',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails the export when SDK session metadata cannot be fetched', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: '45678',
    }));

    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );

    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('http://127.0.0.1:45678/api/search?')) {
        return new Response(JSON.stringify({
          observations: [{ memory_session_id: 'memory-a' }],
          sessions: [],
          prompts: [],
        }), { status: 200 });
      }

      if (url === 'http://127.0.0.1:45678/api/sdk-sessions/batch') {
        return new Response('worker unavailable', {
          status: 503,
          statusText: 'Service Unavailable',
        });
      }

      return new Response('unexpected url', { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');
    const outputFile = join(tempDir, 'export.json');

    await expect(exportMemories('needle', outputFile)).rejects.toThrow(
      'Failed to fetch SDK sessions: 503 Service Unavailable worker unavailable',
    );
    expect(existsSync(outputFile)).toBe(false);
  });

  it('fails deterministically when a worker request times out', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: '45678',
    }));

    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );

    const fetchMock = mock(async () => {
      throw new DOMException('The operation was aborted.', 'AbortError');
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');

    await expect(exportMemories('needle', join(tempDir, 'export.json'))).rejects.toThrow(
      'Worker request timed out after 30000ms',
    );
  });

  it('translates standalone type:<id> queries into observation type filters', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({
      MEMINDEX_WORKER_PORT: '45678',
    }));

    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );

    const requestedUrls: string[] = [];
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.startsWith('http://127.0.0.1:45678/api/search?')) {
        return new Response(JSON.stringify({
          observations: [{ id: 1, type: 'bugfix', title: 'Repair cache', memory_session_id: 'memory-a' }],
          sessions: [],
          prompts: [],
        }), { status: 200 });
      }
      if (url === 'http://127.0.0.1:45678/api/sdk-sessions/batch') {
        return new Response(JSON.stringify([{ memory_session_id: 'memory-a', project: 'selected=project' }]), { status: 200 });
      }
      return new Response('unexpected url', { status: 500 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { exportMemories } = await import('../../scripts/export-memories.ts');
    const outputFile = join(tempDir, 'type-export.json');

    await exportMemories('type:bugfix', outputFile, 'selected=project');

    const searchUrl = new URL(requestedUrls[0]);
    expect(searchUrl.searchParams.get('query')).toBe('');
    expect(searchUrl.searchParams.get('type')).toBe('observations');
    expect(searchUrl.searchParams.get('obs_type')).toBe('bugfix');
    expect(searchUrl.searchParams.get('project')).toBe('selected=project');

    const exported = JSON.parse(readFileSync(outputFile, 'utf-8'));
    expect(exported.query).toBe('type:bugfix');
    expect(exported.totalObservations).toBe(1);
    expect(exported.totalSummaries).toBe(0);
    expect(exported.totalPrompts).toBe(0);
  });
});
