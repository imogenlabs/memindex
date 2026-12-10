import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';

import { legacyAliasCheck, probeChromaDiagnostics, probeWorkerHealth, treeSitterCliCheck } from '../../src/npx-cli/commands/doctor.js';
import { answeringWorkerChallenge } from '../helpers/worker-identity.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const WORKER_URL = 'http://127.0.0.1:38777';
const OVERRIDES = ['onnxruntime>=1.20', 'protobuf<7', 'chromadb==1.5.9'];

let fetchSpy: ReturnType<typeof spyOn> | null = null;
let requestedUrls: string[] = [];

function workerReportingChroma(chroma: unknown, status = 200): void {
  fetchSpy?.mockImplementation(answeringWorkerChallenge(async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input));
    return new Response(JSON.stringify({ health: { chroma } }), { status });
  }));
}

function chromaState(overrides: Record<string, unknown> = {}) {
  return {
    count: 1,
    lastExit: { timestamp: '2026-07-23T12:00:00.000Z', code: null, signal: 'SIGSEGV' },
    chromaMcpVersion: '0.2.6',
    dependencyOverrides: OVERRIDES,
    prewarm: { consecutiveFailures: 0, state: 'ok' },
    ...overrides,
  };
}

describe('npx doctor Chroma diagnostics', () => {
  beforeEach(() => {
    requestedUrls = [];
    fetchSpy = spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
  });

  it('reports the last exit by signal with versions and overrides', async () => {
    workerReportingChroma(chromaState());

    const [row, ...rest] = await probeChromaDiagnostics(WORKER_URL);

    expect(requestedUrls).toEqual([`${WORKER_URL}/api/admin/doctor`]);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ name: 'Chroma child exits', status: 'warn', required: false });
    expect(row.detail).toContain('1 unexpected exit(s) since the worker started, last by signal SIGSEGV');
    expect(row.detail).toContain('2026-07-23T12:00:00.000Z');
    expect(row.detail).toContain('chroma-mcp 0.2.6');
    expect(row.detail).toContain('onnxruntime>=1.20, protobuf<7, chromadb==1.5.9');
  });

  it('reports a crash inside chroma-mcp as uvx\'s exit code', async () => {
    workerReportingChroma(chromaState({
      count: 3,
      lastExit: { timestamp: '2026-07-23T12:00:00.000Z', code: 139, signal: null },
    }));

    const [row] = await probeChromaDiagnostics(WORKER_URL);

    expect(row.detail).toContain('3 unexpected exit(s) since the worker started, last by exit code 139');
  });

  it('warns when the prewarm breaker has paused or stopped spawning uvx', async () => {
    workerReportingChroma(chromaState({ count: 0, lastExit: null, prewarm: { consecutiveFailures: 20, state: 'stopped' } }));
    const stopped = await probeChromaDiagnostics(WORKER_URL);
    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({ name: 'Chroma prewarm', status: 'warn', required: false });
    expect(stopped[0].detail).toContain('stopped after 20 consecutive uvx failures');

    workerReportingChroma(chromaState({ count: 0, lastExit: null, prewarm: { consecutiveFailures: 6, state: 'paused' } }));
    const paused = await probeChromaDiagnostics(WORKER_URL);
    expect(paused[0].detail).toContain('paused after 6 consecutive uvx failures');
  });

  it('warns when a corrupt collection was dropped and is being rebuilt (#3202)', async () => {
    workerReportingChroma(chromaState({
      count: 0,
      lastExit: null,
      collectionDrop: {
        collection: 'cm__memindex',
        droppedAt: '2026-09-30T10:00:00.000Z',
        documentCount: 48213,
        error: 'Failed to apply logs to the hnsw segment writer',
      },
    }));

    const rows = await probeChromaDiagnostics(WORKER_URL);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'Chroma collection', status: 'warn', required: false });
    expect(rows[0].detail).toContain('cm__memindex had a corrupt HNSW segment and was dropped at 2026-09-30T10:00:00.000Z (48213 documents)');
    expect(rows[0].detail).toContain('rebuilt from SQLite');
  });

  it('shows no rows for a healthy child, including from an older worker without prewarm state', async () => {
    workerReportingChroma({ ...chromaState({ count: 0, lastExit: null }), prewarm: undefined });

    expect(await probeChromaDiagnostics(WORKER_URL)).toEqual([]);
  });

  it('shows no rows when the worker is unreachable or the endpoint fails', async () => {
    fetchSpy?.mockImplementation(async () => { throw new Error('connection refused'); });
    expect(await probeChromaDiagnostics(WORKER_URL)).toEqual([]);

    workerReportingChroma(chromaState(), 500);
    expect(await probeChromaDiagnostics(WORKER_URL)).toEqual([]);
  });

  it('ignores a missing or malformed admin Chroma payload', async () => {
    workerReportingChroma({ count: 'not-a-number' });
    expect(await probeChromaDiagnostics(WORKER_URL)).toEqual([]);

    workerReportingChroma(chromaState({ prewarm: { consecutiveFailures: 3, state: 'exploded' } }));
    expect(await probeChromaDiagnostics(WORKER_URL)).toEqual([]);

    workerReportingChroma(undefined);
    expect(await probeChromaDiagnostics(WORKER_URL)).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('npx doctor tree-sitter CLI row', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'doctor-tree-sitter-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('checks the executable at the plugin root the worker runs from', async () => {
    const cliDir = join(root, 'node_modules', 'tree-sitter-cli');
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(join(cliDir, 'tree-sitter'), "#!/usr/bin/env node\nprocess.stdout.write('tree-sitter 0.26.8\\n');\n");
    chmodSync(join(cliDir, 'tree-sitter'), 0o755);

    expect(await treeSitterCliCheck(root)).toMatchObject({ name: 'tree-sitter CLI', status: 'ok', required: false });
  });

  function writeCli(dir: string, script: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'tree-sitter'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, 'tree-sitter'), 0o755);
  }

  it('warns with the repair hint when the executable is missing', async () => {
    const row = await treeSitterCliCheck(root, join(root, 'empty-path'));
    expect(row).toMatchObject({ status: 'warn', required: false });
    expect(row.detail).toContain('missing at');
    expect(row.detail).toContain('npx memindex repair');
    expect(row.detail).toContain('on PATH');
  });

  // #4858: musl has no tree-sitter release build, so the package-local one is
  // missing, but the parser falls back to a working tree-sitter on PATH.
  it('is ok when the package-local executable is missing but a working one is on PATH', async () => {
    const pathDir = join(root, 'path-bin');
    writeCli(pathDir, 'echo "tree-sitter 0.26.9"');

    const row = await treeSitterCliCheck(root, pathDir);
    expect(row).toMatchObject({ status: 'ok', detail: 'tree-sitter on PATH' });
  });

  it('is ok when the package-local executable cannot run but a working one is on PATH', async () => {
    writeCli(join(root, 'node_modules', 'tree-sitter-cli'), "echo 'Error loading shared library' >&2\nexit 127");
    const pathDir = join(root, 'path-bin');
    writeCli(pathDir, 'echo "tree-sitter 0.26.9"');

    const row = await treeSitterCliCheck(root, pathDir);
    expect(row).toMatchObject({ status: 'ok', detail: join(pathDir, 'tree-sitter') });
  });

  it('reports why the package-local executable cannot run when nothing on PATH works', async () => {
    writeCli(join(root, 'node_modules', 'tree-sitter-cli'), "echo 'Error loading shared library' >&2\nexit 127");

    const row = await treeSitterCliCheck(root, join(root, 'empty-path'));
    expect(row.status).toBe('warn');
    expect(row.detail).toContain('Error loading shared library');
  });
});

describe('npx doctor worker data folder', () => {
  let root: string;
  let fixtureHome: string;
  let previousHome: string | undefined;
  let healthSpy: ReturnType<typeof spyOn>;

  function workerReportingHealth(body: Record<string, unknown>): void {
    healthSpy.mockImplementation(async () => new Response(JSON.stringify({ status: 'ok', ...body }), { status: 200 }));
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'doctor-data-dir-'));
    // This fixture distinguishes a persistent home from the OS temp directory.
    // Give it a disposable home outside tmpdir without consulting the account home.
    fixtureHome = mkdtempSync(join(process.cwd(), '.doctor-home-'));
    previousHome = process.env.HOME;
    process.env.HOME = fixtureHome;
    healthSpy = spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    healthSpy.mockRestore();
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    removeTree(fixtureHome, process.cwd());
    rmSync(root, { recursive: true, force: true });
  });

  it('reports a worker on the port that writes somewhere else as foreign, and fails', async () => {
    workerReportingHealth({ dataDir: join(root, 'grok-live', '.memindex'), pid: 4242, version: '1.0.0' });

    const worker = await probeWorkerHealth('127.0.0.1', '38777', join(root, '.memindex'));

    expect(worker).toMatchObject({ status: 'fail', foreign: true });
    expect(worker.detail).toContain('foreign worker');
    expect(worker.detail).toContain(join(root, 'grok-live', '.memindex'));
    expect(worker.detail).toContain('npx memindex restart');
    expect(worker.detail).toContain('observations wait in the hook spool and prompts and context are not delivered');
  });

  it('does not promise restart will replace a worker on a real folder', async () => {
    const customDir = join(homedir(), 'custom-memindex');
    workerReportingHealth({ dataDir: customDir, pid: 4242 });

    const worker = await probeWorkerHealth('127.0.0.1', '38777', join(root, '.memindex'));

    expect(worker).toMatchObject({ status: 'fail', foreign: true });
    expect(worker.detail).toContain(`set MEMINDEX_DATA_DIR=${customDir}`);
    expect(worker.detail).toContain('stop pid 4242');
  });

  it('warns when the worker runs a different version from this command', async () => {
    workerReportingHealth({ dataDir: join(root, '.memindex'), version: '0.0.1-older' });

    const worker = await probeWorkerHealth('127.0.0.1', '38777', join(root, '.memindex'), '9.9.9');

    expect(worker).toMatchObject({ status: 'warn', foreign: false });
    expect(worker.detail).toContain('v0.0.1-older');
    expect(worker.detail).toContain('v9.9.9');
    expect(worker.detail).toContain('npx memindex restart');
  });

  it('calls a worker on the same folder, or one too old to say, healthy', async () => {
    workerReportingHealth({ dataDir: join(root, '.memindex') });
    expect(await probeWorkerHealth('127.0.0.1', '38777', join(root, '.memindex'))).toMatchObject({ status: 'ok', foreign: false });

    workerReportingHealth({});
    expect(await probeWorkerHealth('127.0.0.1', '38777', join(root, '.memindex'))).toMatchObject({ status: 'ok', foreign: false });
  });
});

describe('npx doctor legacy shell alias', () => {
  it('is ok when no shell rc carries the alias', () => {
    expect(legacyAliasCheck([])).toMatchObject({ name: 'Legacy shell alias', status: 'ok', required: false });
  });

  it('warns, names the files, and points at the command that strips the alias', () => {
    const result = legacyAliasCheck([
      { filePath: '/home/u/.bashrc', spansMultipleLines: false },
      { filePath: '/home/u/.zshrc', spansMultipleLines: false },
    ]);
    expect(result.status).toBe('warn');
    expect(result.required).toBe(false);
    expect(result.detail).toContain('/home/u/.bashrc');
    expect(result.detail).toContain('/home/u/.zshrc');
    expect(result.detail).toContain('npx memindex install');
  });

  // install leaves a multiline definition alone (deleting its first line would
  // break the shell rc), so pointing at install would never fix it.
  it('tells the user to remove a multiline alias by hand, not to run install', () => {
    const result = legacyAliasCheck([{ filePath: '/home/u/.bashrc', spansMultipleLines: true }]);
    expect(result.status).toBe('warn');
    expect(result.detail).toContain('/home/u/.bashrc');
    expect(result.detail).toContain('by hand');
    expect(result.detail).not.toContain('npx memindex install');
  });

  it('gives each file its own fix when only one alias spans multiple lines', () => {
    const result = legacyAliasCheck([
      { filePath: '/home/u/.bashrc', spansMultipleLines: true },
      { filePath: '/home/u/.zshrc', spansMultipleLines: false },
    ]);
    expect(result.detail).toContain('run `npx memindex install` to remove it from /home/u/.zshrc');
    expect(result.detail).toContain('remove it by hand from /home/u/.bashrc');
  });
});
