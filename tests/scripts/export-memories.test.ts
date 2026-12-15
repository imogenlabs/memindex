import { getOrCreateWorkerSecret } from '../../src/shared/worker-auth.js';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { WORKER_JSON_BODY_LIMIT_BYTES } from '../../src/shared/worker-http-limits.js';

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

  it('splits large parent lookups by encoded bytes and keeps one copy of each session in time order', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '45678' }));
    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );
    const output = join(tempDir, 'history.json');
    const ids = Array.from({ length: 6000 }, (_, i) => `${i}-${'文'.repeat(300)}`);
    const prompts = [{ id: 11 }, { id: 12 }];
    const received: string[] = [], promptIds: number[] = [];
    let requests = 0;
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/search?')) return Response.json({
        observations: ids.map(memory_session_id => ({ memory_session_id })), sessions: [], prompts,
      });
      const body = String(init?.body);
      if (Buffer.byteLength(body) > WORKER_JSON_BODY_LIMIT_BYTES) return new Response('Too large', { status: 413 });
      const batch = JSON.parse(body);
      received.push(...batch.memorySessionIds);
      promptIds.push(...(batch.promptIds ?? []));
      requests++;
      const common = { id: 1, started_at_epoch: 20 };
      return Response.json(batch.promptIds
        ? [{ id: 3, started_at_epoch: 30 }, common]
        : [common, { id: 2, started_at_epoch: 10 }]);
    }) as typeof fetch;
    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await exportMemories('', output);
    expect(requests).toBeGreaterThan(1);
    expect(received).toEqual(ids);
    expect(promptIds).toEqual([11, 12]);
    const archive = JSON.parse(readFileSync(output, 'utf8'));
    expect(archive.totalSessions).toBe(3);
    expect(archive.sessions.map((row: { id: number }) => row.id)).toEqual([3, 1, 2]);
  });

  it('keeps the previous archive if a later parent lookup fails', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '45678' }));
    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );
    const output = join(tempDir, 'history.json');
    writeFileSync(output, 'previous archive');
    const bytes = WORKER_JSON_BODY_LIMIT_BYTES - Buffer.byteLength(JSON.stringify({ memorySessionIds: [''] }));
    const observations = [{ memory_session_id: 'a'.repeat(bytes) }, { memory_session_id: 'b' }];
    const sizes: number[] = [];
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/search?')) return Response.json({ observations, sessions: [], prompts: [] });
      sizes.push(Buffer.byteLength(String(init?.body)));
      return sizes.length === 1 ? Response.json([]) : new Response('unavailable', { status: 503 });
    }) as typeof fetch;
    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await expect(exportMemories('', output)).rejects.toThrow('Failed to fetch SDK sessions: 503');
    expect(sizes).toEqual([WORKER_JSON_BODY_LIMIT_BYTES, Buffer.byteLength(JSON.stringify({ memorySessionIds: ['b'] }))]);
    expect(readFileSync(output, 'utf8')).toBe('previous archive');
  });

  it('rejects a single oversized reference without sending it or exposing it in the error', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-export-'));
    process.env.MEMINDEX_DATA_DIR = tempDir;
    getOrCreateWorkerSecret(tempDir);
    process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN = '1';
    writeFileSync(join(tempDir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '45678' }));
    consoleSpies.push(
      spyOn(console, 'log').mockImplementation(() => {}),
      spyOn(console, 'warn').mockImplementation(() => {}),
      spyOn(console, 'error').mockImplementation(() => {}),
    );
    const output = join(tempDir, 'history.json');
    const search = mock(async () => Response.json({
      observations: [{ memory_session_id: 'x'.repeat(WORKER_JSON_BODY_LIMIT_BYTES) }], sessions: [], prompts: [],
    }));
    globalThis.fetch = search as typeof fetch;
    const { exportMemories } = await import('../../scripts/export-memories.ts');
    await expect(exportMemories('', output)).rejects.toThrow(/^A session reference exceeds the worker request limit\.$/);
    expect(search).toHaveBeenCalledTimes(1);
    expect(existsSync(output)).toBe(false);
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
