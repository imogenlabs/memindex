import { removeTree } from '../../src/shared/safe-remove.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getObservationsByFilePath } from '../../src/services/sqlite/observations/get.js';

import { describe, it, expect, beforeEach, afterEach, afterAll, spyOn, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync, utimesSync, statSync, symlinkSync } from 'fs';
import { tmpdir, homedir } from 'os';
import { join } from 'path';
import { resolveDbPath } from '../../src/shared/paths.js';
import type { NormalizedHookInput } from '../../src/cli/types.js';

import * as realSettingsDefaultsManager from '../../src/shared/SettingsDefaultsManager.js';
import * as realHookSettings from '../../src/shared/hook-settings.js';
import * as realWorkerUtils from '../../src/shared/worker-utils.js';
import * as realProjectName from '../../src/utils/project-name.js';
import * as realProjectFilter from '../../src/utils/project-filter.js';
import * as realTreeSitterBinPath from '../../src/services/smart-file-read/tree-sitter-bin-path.js';
import * as realWorkspacePath from '../../src/services/smart-file-read/workspace-path.js';

const realSettingsSnapshot = { ...realSettingsDefaultsManager };
const realHookSettingsSnapshot = { ...realHookSettings };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };
const realProjectNameSnapshot = { ...realProjectName };
const realProjectFilterSnapshot = { ...realProjectFilter };
const realTreeSitterBinPathSnapshot = { ...realTreeSitterBinPath };
const realWorkspacePathSnapshot = { ...realWorkspacePath };

mock.module('../../src/shared/SettingsDefaultsManager.js', () => ({
  SettingsDefaultsManager: {
    get: (key: string) => {
      if (key === 'MEMINDEX_DATA_DIR') return join(homedir(), '.memindex');
      return '';
    },
    getInt: () => 0,
    loadFromFile: () => ({ MEMINDEX_EXCLUDED_PROJECTS: [] }),
  },
}));

let fileReadGateSetting: string | undefined = 'true';
let runtimeSettings: Record<string, string> = {};
mock.module('../../src/shared/hook-settings.js', () => ({
  ...realHookSettingsSnapshot,
  loadFromFileOnce: () => ({
    MEMINDEX_EXCLUDED_PROJECTS: '',
    MEMINDEX_FILE_READ_GATE_ENABLED: fileReadGateSetting,
    ...runtimeSettings,
  }),
}));

const workerFallbackCalls: Array<{ url: string; method: string; body: unknown; options: unknown }> = [];

mock.module('../../src/shared/worker-utils.js', () => ({
  executeWithWorkerFallback: (
    url: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    body?: unknown,
    options?: { timeoutMs?: number },
  ) => {
    workerFallbackCalls.push({ url, method, body, options });
    return realWorkerUtilsSnapshot.executeWithWorkerFallback(url, method, body, options);
  },
  ensureWorkerRunning: () => Promise.resolve(true),
  getWorkerPort: () => 38777,
  workerHttpRequest: (apiPath: string, options?: any) => {
    const url = `http://127.0.0.1:38777${apiPath}`;
    return globalThis.fetch(url, {
      method: options?.method ?? 'GET',
      headers: options?.headers,
      body: options?.body,
    });
  },
}));

mock.module('../../src/utils/project-name.js', () => ({
  getProjectName: () => 'test-project',
  getProjectContext: () => ({ allProjects: ['test-project'] }),
  getProjectContextWithRoot: () => ({ context: { primary: 'test-project', allProjects: ['test-project'] }, repoRoot: null }),
}));

mock.module('../../src/utils/project-filter.js', () => ({
  isProjectExcluded: () => false,
}));

let treeSitterCliAvailable = true;
mock.module('../../src/services/smart-file-read/tree-sitter-bin-path.js', () => ({
  ...realTreeSitterBinPathSnapshot,
  isTreeSitterCliAvailable: () => treeSitterCliAvailable,
}));

const workspaceContainmentChecks: Array<{ filePath: string; workspaceCwd: string | undefined }> = [];
mock.module('../../src/services/smart-file-read/workspace-path.js', () => ({
  ...realWorkspacePathSnapshot,
  resolveWithinWorkspace: (filePath: string, workspaceCwd?: string) => {
    workspaceContainmentChecks.push({ filePath, workspaceCwd });
    return realWorkspacePathSnapshot.resolveWithinWorkspace(filePath, workspaceCwd);
  },
}));

import {
  fileContextHandler,
  FILE_CONTEXT_WORKER_BUDGET_MS,
} from '../../src/cli/handlers/file-context.js';
import { claimFileContextInjection } from '../../src/cli/handlers/file-context-dedupe.js';
import { logger } from '../../src/utils/logger.js';

const PADDING = 'x'.repeat(2_000);
const FILE_READ_GATE_DENY_MIN_BYTES = 32 * 1024;
const LINE_COUNT_CHUNK_BYTES = 64 * 1024;

const GATED_FILE_LINE_COUNT = 600;
const GATED_FILE_CONTENT = Array.from(
  { length: GATED_FILE_LINE_COUNT },
  (_, index) => `export const fixtureValue${index} = ${index}; // read-gate fixture line`,
).join('\n') + '\n';
if (GATED_FILE_CONTENT.length < FILE_READ_GATE_DENY_MIN_BYTES) {
  throw new Error(`GATED_FILE_CONTENT is ${GATED_FILE_CONTENT.length} bytes, under the deny threshold`);
}

let tmpDir: string;
let testFile: string;
let gatedFile: string;
let loggerSpies: ReturnType<typeof spyOn>[] = [];
let fetchSpy: ReturnType<typeof spyOn> | null = null;

function makeObservationsResponse(observations: Array<{ id: number; created_at_epoch: number; type?: string; title?: string; session?: string; metadata?: Record<string, unknown> }>) {
  return new Response(
    JSON.stringify({
      observations: observations.map(o => ({
        id: o.id,
        memory_session_id: o.session ?? `session-${o.id}`,
        metadata: o.metadata ? JSON.stringify(o.metadata) : null,
        title: o.title ?? `Observation ${o.id}`,
        type: o.type ?? 'discovery',
        created_at_epoch: o.created_at_epoch,
        files_read: JSON.stringify([]),
        files_modified: JSON.stringify(['test.md']),
      })),
      count: observations.length,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

let prevDataDir: string | undefined;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'file-context-test-'));
  testFile = join(tmpDir, 'test.md');
  writeFileSync(testFile, PADDING);
  gatedFile = join(tmpDir, 'gated.ts');
  writeFileSync(gatedFile, GATED_FILE_CONTENT);
  fileReadGateSetting = 'true';
  runtimeSettings = {};
  treeSitterCliAvailable = true;
  workerFallbackCalls.length = 0;
  workspaceContainmentChecks.length = 0;

  prevDataDir = process.env.MEMINDEX_DATA_DIR;
  process.env.MEMINDEX_DATA_DIR = join(tmpDir, 'data');

  loggerSpies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'debug').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  loggerSpies.forEach(s => s.mockRestore());
  if (fetchSpy) {
    fetchSpy.mockRestore();
    fetchSpy = null;
  }
  if (prevDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = prevDataDir;
  try { removeTree(tmpDir, tmpdir()); } catch {}
});

afterAll(() => {
  mock.module('../../src/shared/SettingsDefaultsManager.js', () => realSettingsSnapshot);
  mock.module('../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
  mock.module('../../src/utils/project-name.js', () => realProjectNameSnapshot);
  mock.module('../../src/utils/project-filter.js', () => realProjectFilterSnapshot);
  mock.module('../../src/services/smart-file-read/tree-sitter-bin-path.js', () => realTreeSitterBinPathSnapshot);
  mock.module('../../src/services/smart-file-read/workspace-path.js', () => realWorkspacePathSnapshot);
  realWorkerUtilsSnapshot.clearPortCache();
});

describe('fileContextHandler — #2094 (no Read mutation)', () => {
  it('skips file-context injection for subagent reads when agentId is present', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      agentId: 'subagent-1',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('scopes file history and native memory lookups to the calling platform', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).includes('/api/mem-search')
        ? new Response(JSON.stringify({ content: [{ type: 'text', text: 'scoped memory result' }] }), { headers: { 'Content-Type': 'application/json' } })
        : makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );
    await fileContextHandler.execute({ sessionId: 'platform-file', cwd: tmpDir, platform: 'claude-code', toolName: 'Read', toolInput: { file_path: testFile } });
    const fileCall = workerFallbackCalls.find(call => call.url.startsWith('/api/observations/by-file'))!;
    expect(new URL(fileCall.url, 'http://fixture').searchParams.get('platformSource')).toBe('claude');
    await fileContextHandler.execute({ sessionId: 'platform-memory', cwd: tmpDir, platform: 'codex', toolName: 'memory_search', toolInput: { query: 'preferences' } });
    expect(workerFallbackCalls.find(call => call.url === '/api/mem-search')?.body).toMatchObject({ platformSource: 'codex' });
  });

  it('still injects file context for the main session', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () =>
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });

  it('does not skip when only agentType is present', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      agentType: 'worker',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput?.additionalContext).toContain('prior observations');
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('injects timeline context but never sets updatedInput on an unconstrained Read', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: future }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput).toBeDefined();
    expect(result.hookSpecificOutput!.additionalContext).toContain('prior observations');
    expect((result.hookSpecificOutput as any).updatedInput).toBeUndefined();
    expect(result.hookSpecificOutput!.permissionDecision).toBeUndefined();
  });

  it('does not set updatedInput on a targeted Read either', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: future }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile, offset: 289, limit: 140 },
    });

    expect(result.hookSpecificOutput).toBeDefined();
    expect((result.hookSpecificOutput as any).updatedInput).toBeUndefined();
  });

  it('skips entirely when file mtime is newer than newest observation (#1719 still honored)', async () => {
    const stale = Date.now() - 3_600_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([
        { id: 1, created_at_epoch: stale },
        { id: 2, created_at_epoch: stale - 1000 },
      ])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.continue).toBe(true);
    expect(result.hookSpecificOutput).toBeUndefined();
  });

  it('still shows an imported review ruling when the file changed after it was written, and drops the stale notes', async () => {
    const stale = Date.now() - 3_600_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([
        { id: 1, created_at_epoch: stale, title: 'An old note about the file' },
        { id: 2, created_at_epoch: stale - 1000, type: 'decision', title: 'Review ruling on test.md: use the helper (PR #4)', metadata: { source: 'github-review' } },
      ])
    );

    const result = await fileContextHandler.execute({ sessionId: 'sess', cwd: tmpDir, toolName: 'Read', toolInput: { file_path: testFile } });

    const context = (result.hookSpecificOutput as any).additionalContext as string;
    expect(context).toContain('Review ruling on test.md');
    expect(context).not.toContain('An old note about the file');
  });

  it('lists every note written by hand, though they share one manual session', async () => {
    const past = (Date.now() - 3_600_000) / 1000;
    utimesSync(testFile, past, past);
    const now = Date.now();
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([
        { id: 1, created_at_epoch: now, session: 'manual-demo-claude', title: 'First ruling on this file' },
        { id: 2, created_at_epoch: now - 1000, session: 'manual-demo-claude', title: 'Second ruling on this file' },
      ])
    );

    const result = await fileContextHandler.execute({ sessionId: 'sess', cwd: tmpDir, toolName: 'Read', toolInput: { file_path: testFile } });

    const context = (result.hookSpecificOutput as any).additionalContext as string;
    expect(context).toContain('First ruling on this file');
    expect(context).toContain('Second ruling on this file');
  });

  it('still injects context when file mtime is older than newest observation', async () => {
    const past = (Date.now() - 3_600_000) / 1000;
    utimesSync(testFile, past, past);

    const now = Date.now();
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: now }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput).toBeDefined();
    expect(result.hookSpecificOutput!.additionalContext).toContain('prior observations');
    expect((result.hookSpecificOutput as any).updatedInput).toBeUndefined();
  });

  it('header text no longer claims the file was truncated', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: future }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    const ctx = result.hookSpecificOutput!.additionalContext as string;
    expect(ctx).not.toContain('Only line 1 was read');
    expect(ctx).toContain('full requested section');
  });

  it('accepts a Codex filePaths array and joins per-file context blocks', async () => {
    const otherFile = join(tmpDir, 'other.md');
    writeFileSync(otherFile, PADDING);

    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((url: string | URL | Request) => {
      const text = String(url);
      if (text.includes('other.md')) {
        return Promise.resolve(makeObservationsResponse([{ id: 2, created_at_epoch: future, title: 'Other file context' }]));
      }
      return Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future, title: 'Main file context' }]));
    });

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Bash',
      toolInput: { filePaths: [testFile, otherFile] },
    });

    const ctx = result.hookSpecificOutput!.additionalContext as string;
    expect(ctx).toContain('Main file context');
    expect(ctx).toContain('Other file context');
    expect(ctx).toContain('\n\n---\n\n');
  });

  it('keeps successful timelines when one file lookup fails', async () => {
    const otherFile = join(tmpDir, 'other.md');
    writeFileSync(otherFile, PADDING);

    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((url: string | URL | Request) => {
      const text = String(url);
      if (text.includes('other.md')) {
        return Promise.reject(new Error('worker unavailable'));
      }
      return Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future, title: 'Main file context' }]));
    });

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Bash',
      toolInput: { filePaths: [testFile, otherFile] },
    });

    const ctx = result.hookSpecificOutput!.additionalContext as string;
    expect(ctx).toContain('Main file context');
    expect(ctx).not.toContain('worker unavailable');
  });

  it('queries with BOTH absolute and cwd-relative path candidates (#2691)', async () => {
    const future = Date.now() + 60_000;
    let capturedUrl = '';
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((url: string | URL | Request) => {
      capturedUrl = String(url);
      return Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]));
    });

    await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    const parsed = new URL(capturedUrl);
    const pathParams = parsed.searchParams.getAll('path');
    const absoluteForm = testFile.split(/[\\/]/).join('/');
    expect(pathParams).toContain(absoluteForm);
    expect(pathParams).toContain('test.md');
    expect(pathParams.length).toBeGreaterThanOrEqual(2);
  });

  it('injects once per (session, file) — a second unchanged Read is deduped (#3480)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    const first = await fileContextHandler.execute({
      sessionId: 'sess-dedupe',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(first.hookSpecificOutput?.additionalContext).toContain('prior observations');

    const second = await fileContextHandler.execute({
      sessionId: 'sess-dedupe',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(second.continue).toBe(true);
    expect(second.hookSpecificOutput).toBeUndefined();
  });

  it('persists the injection gate as a SQLite row, not a JSON side-store (#3608 step 4)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    const injected = await fileContextHandler.execute({
      sessionId: 'sess-sqlite-gate',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(injected.hookSpecificOutput?.additionalContext).toContain('prior observations');

    const db = new Database(resolveDbPath(), { readonly: true });
    try {
      const row = db.query(`
        SELECT file_path, observation_epoch
        FROM file_context_injections
        WHERE session_id = ?
      `).get('sess-sqlite-gate') as { file_path: string; observation_epoch: number } | null;

      expect(row).not.toBeNull();
      expect(row!.file_path).toBe(testFile);
      expect(row!.observation_epoch).toBe(future);
    } finally {
      db.close();
    }
  });

  it('grants the injection claim to exactly one caller for the same (session, file, epoch) (#3608 step 4)', () => {
    const epoch = Date.now() + 60_000;
    const claims = [
      claimFileContextInjection('sess-claim', testFile, epoch),
      claimFileContextInjection('sess-claim', testFile, epoch),
    ];
    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it('never rolls the stored epoch back to an older observation (#3608 step 4)', async () => {
    const newer = Date.now() + 120_000;
    const older = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 2, created_at_epoch: newer }]))
    );
    await fileContextHandler.execute({
      sessionId: 'sess-monotonic',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    fetchSpy.mockRestore();
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: older }]))
    );
    const late = await fileContextHandler.execute({
      sessionId: 'sess-monotonic',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(late.hookSpecificOutput).toBeUndefined();

    const db = new Database(resolveDbPath(), { readonly: true });
    try {
      const row = db.query(`
        SELECT observation_epoch FROM file_context_injections WHERE session_id = ?
      `).get('sess-monotonic') as { observation_epoch: number } | null;
      expect(row!.observation_epoch).toBe(newer);
    } finally {
      db.close();
    }
  });

  it('fails open when the gate database cannot be opened (#3608 step 4)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    const blocker = join(tmpDir, 'not-a-directory');
    writeFileSync(blocker, '');
    process.env.MEMINDEX_DATA_DIR = join(blocker, 'data');

    const first = await fileContextHandler.execute({
      sessionId: 'sess-broken-gate',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    const second = await fileContextHandler.execute({
      sessionId: 'sess-broken-gate',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(first.hookSpecificOutput?.additionalContext).toContain('prior observations');
    expect(second.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });

  it('re-injects when a NEW observation is recorded since the last injection (#3480)', async () => {
    const first_epoch = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: first_epoch }]))
    );
    const first = await fileContextHandler.execute({
      sessionId: 'sess-new-obs',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(first.hookSpecificOutput?.additionalContext).toContain('prior observations');

    fetchSpy.mockRestore();
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([
        { id: 1, created_at_epoch: first_epoch },
        { id: 2, created_at_epoch: first_epoch + 30_000, title: 'Fresh observation' },
      ]))
    );
    const second = await fileContextHandler.execute({
      sessionId: 'sess-new-obs',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(second.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });

  it('dedupe is scoped per session — a different session still gets its injection (#3480)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    await fileContextHandler.execute({
      sessionId: 'sess-A',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    const other = await fileContextHandler.execute({
      sessionId: 'sess-B',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(other.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });

  it('skips directories before querying file history', async () => {
    const directoryPath = join(tmpDir, 'large-dir');
    mkdirSync(directoryPath);
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Bash',
      toolInput: { filePaths: [directoryPath] },
    });

    expect(result.continue).toBe(true);
    expect(result.hookSpecificOutput).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('isolates sessions whose ids differ only in path-sanitized chars (#3486)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    await fileContextHandler.execute({
      sessionId: 'a.b',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    const other = await fileContextHandler.execute({
      sessionId: 'a:b',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(other.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });

  it('dedupes dot-segment path aliases of the same file in a session (#3486)', async () => {
    const future = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([{ id: 1, created_at_epoch: future }]))
    );

    const subDir = join(tmpDir, 'sub');
    mkdirSync(subDir);
    const aliasPath = `${subDir}/../test.md`;

    const first = await fileContextHandler.execute({
      sessionId: 'sess-alias',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });
    expect(first.hookSpecificOutput?.additionalContext).toContain('prior observations');

    const second = await fileContextHandler.execute({
      sessionId: 'sess-alias',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: aliasPath },
    });
    expect(second.continue).toBe(true);
    expect(second.hookSpecificOutput).toBeUndefined();
  });
});

describe('fileContextHandler — #4558 (server runtime)', () => {
  const serverSettings = {
    MEMINDEX_RUNTIME: 'server',
    MEMINDEX_SERVER_URL: 'https://mem.example.test',
    MEMINDEX_SERVER_API_KEY: 'test-key',
    MEMINDEX_SERVER_PROJECT_ID: 'proj-1',
  };

  it('never calls the worker in server runtime, so no local worker is lazy-spawned', async () => {
    runtimeSettings = serverSettings;
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(workerFallbackCalls).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts the legacy server-beta runtime value', async () => {
    runtimeSettings = { ...serverSettings, MEMINDEX_RUNTIME: 'server-beta' };
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(workerFallbackCalls).toHaveLength(0);
  });

  it('still queries the worker when server runtime is incomplete and falls back to worker', async () => {
    runtimeSettings = { MEMINDEX_RUNTIME: 'server' };
    fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
      makeObservationsResponse([{ id: 1, created_at_epoch: Date.now() + 60_000 }])
    );

    const result = await fileContextHandler.execute({
      sessionId: 'sess',
      cwd: tmpDir,
      toolName: 'Read',
      toolInput: { file_path: testFile },
    });

    expect(workerFallbackCalls).toHaveLength(1);
    expect(result.hookSpecificOutput?.additionalContext).toContain('prior observations');
  });
});

describe('fileContextHandler — additive file history', () => {
  const GATED_OBSERVATION_ID = 4242;

  function answerWithFileHistory(createdAtEpoch = Date.now() + 60_000): void {
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(makeObservationsResponse([
        { id: GATED_OBSERVATION_ID, created_at_epoch: createdAtEpoch, title: 'Rate table refactor' },
      ]))
    );
  }

  function claudeCodeRead(
    toolInput: Record<string, unknown>,
    overrides: Partial<NormalizedHookInput> = {},
  ): NormalizedHookInput {
    return {
      sessionId: 'sess-read-gate',
      cwd: tmpDir,
      platform: 'claude-code',
      toolName: 'Read',
      toolInput,
      ...overrides,
    };
  }

  function expectContextNotDeny(result: Awaited<ReturnType<typeof fileContextHandler.execute>>): void {
    expect(result.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(result.hookSpecificOutput?.permissionDecisionReason).toBeUndefined();
    expect(result.hookSpecificOutput?.updatedInput).toBeUndefined();
    expect(result.hookSpecificOutput?.additionalContext).toContain('prior observations');
  }

  it('adds history beside a whole-file Read on Claude Code', async () => {
    answerWithFileHistory();
    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));
    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.hookEventName).toBe('PreToolUse');
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
  });

  it('does not deny a code file under FILE_READ_GATE_DENY_MIN_BYTES — the timeline is context', async () => {
    answerWithFileHistory();
    const mediumFile = join(tmpDir, 'medium-rate-table.ts');
    writeFileSync(mediumFile, GATED_FILE_CONTENT.slice(0, FILE_READ_GATE_DENY_MIN_BYTES - 1));
    utimesSync(mediumFile, new Date(2026, 0, 1), new Date(2026, 0, 1));

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: mediumFile }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
  });

  it('does not deny when MEMINDEX_FILE_READ_GATE_ENABLED is false — the timeline is context', async () => {
    fileReadGateSetting = 'false';
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
  });

  it('adds context without denial on every platform', async () => {
    answerWithFileHistory();

    for (const platform of ['claude-code', 'codex', 'kimi', undefined]) {
      const result = await fileContextHandler.execute(
        claudeCodeRead({ file_path: gatedFile }, { platform, sessionId: `sess-platform-${platform}` })
      );
      expectContextNotDeny(result);
    }
  });

  it('does not deny Qwen Code, which runs the same claude-code hook command — the timeline is context', async () => {
    answerWithFileHistory();

    const result = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile }, { transcriptPath: '/home/dot/.qwen/tmp/abc123/chats/session.json' })
    );

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
  });

  it('does not deny when the tree-sitter CLI is missing (smart_outline cannot parse) — the timeline is context', async () => {
    treeSitterCliAvailable = false;
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
  });

  it('does not deny a Read whose file stat fails with anything but ENOENT — the timeline is still context', async () => {
    const unstatablePath = join(gatedFile, 'nested.ts');
    let statErrorCode: string | undefined;
    try {
      statSync(unstatablePath);
    } catch (error) {
      statErrorCode = (error as NodeJS.ErrnoException).code;
    }
    expect(statErrorCode).toBe('ENOTDIR');
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: unstatablePath }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('lets a targeted Read through (offset 40, limit 20) with context', async () => {
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile, offset: 40, limit: 20 }));

    expectContextNotDeny(result);
  });

  it('passes limits covering the whole file, past EOF, or one line short', async () => {
    answerWithFileHistory();

    const exactLimit = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, limit: GATED_FILE_LINE_COUNT }, { sessionId: 'sess-limit-exact' })
    );
    const pastTheEnd = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, limit: GATED_FILE_LINE_COUNT + 500 }, { sessionId: 'sess-limit-past' })
    );
    const firstLineWindow = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, offset: 1, limit: GATED_FILE_LINE_COUNT }, { sessionId: 'sess-offset-one' })
    );
    const oneLineShort = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, limit: GATED_FILE_LINE_COUNT - 1 }, { sessionId: 'sess-limit-short' })
    );

    expectContextNotDeny(exactLimit);
    expectContextNotDeny(pastTheEnd);
    expectContextNotDeny(firstLineWindow);
    expectContextNotDeny(oneLineShort);
  });

  it('passes a broad Read with no trailing newline', async () => {
    const unterminatedFile = join(tmpDir, 'unterminated.ts');
    writeFileSync(unterminatedFile, GATED_FILE_CONTENT.slice(0, -1));
    answerWithFileHistory();

    const exactLimit = await fileContextHandler.execute(
      claudeCodeRead({ file_path: unterminatedFile, limit: GATED_FILE_LINE_COUNT }, { sessionId: 'sess-unterminated-exact' })
    );
    const oneLineShort = await fileContextHandler.execute(
      claudeCodeRead({ file_path: unterminatedFile, limit: GATED_FILE_LINE_COUNT - 1 }, { sessionId: 'sess-unterminated-short' })
    );

    expectContextNotDeny(exactLimit);
    expectContextNotDeny(oneLineShort);
  });

  it('never denies markdown, JSON or YAML files', async () => {
    const jsonFile = join(tmpDir, 'config.json');
    const yamlFile = join(tmpDir, 'config.yaml');
    writeFileSync(jsonFile, PADDING);
    writeFileSync(yamlFile, PADDING);
    answerWithFileHistory();

    for (const filePath of [testFile, jsonFile, yamlFile]) {
      const result = await fileContextHandler.execute(
        claudeCodeRead({ file_path: filePath }, { sessionId: `sess-${filePath}` })
      );
      expectContextNotDeny(result);
    }
  });

  it('never denies a file outside the session cwd', async () => {
    const projectDir = join(tmpDir, 'project');
    mkdirSync(projectDir);
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { cwd: projectDir }));

    expectContextNotDeny(result);
  });

  it('never denies a symlink in the project to a code file outside it — the smart tools refuse that path', async () => {
    const projectDir = join(tmpDir, 'project');
    const outsideDir = join(tmpDir, 'outside');
    mkdirSync(projectDir);
    mkdirSync(outsideDir);
    const outsideFile = join(outsideDir, 'rate-table.ts');
    writeFileSync(outsideFile, GATED_FILE_CONTENT);
    const linkInProject = join(projectDir, 'rate-table.ts');
    symlinkSync(outsideFile, linkInProject);
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: linkInProject }, { cwd: projectDir }));

    expectContextNotDeny(result);
    expect(result.hookSpecificOutput!.additionalContext).toContain('Rate table refactor');
    await expect(realWorkspacePathSnapshot.resolveWithinWorkspace(linkInProject, projectDir)).rejects.toThrow(/Access denied/);
  });

  it('passes a symlink in the project to a file inside it', async () => {
    const projectDir = join(tmpDir, 'project');
    mkdirSync(join(projectDir, 'src'), { recursive: true });
    const realFile = join(projectDir, 'src', 'rate-table.ts');
    writeFileSync(realFile, GATED_FILE_CONTENT);
    const linkInProject = join(projectDir, 'rate-table-link.ts');
    symlinkSync(realFile, linkInProject);
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: linkInProject }, { cwd: projectDir }));

    expectContextNotDeny(result);
  });

  it('passes Reads when the session cwd is itself a symlink', async () => {
    const realProjectDir = join(tmpDir, 'real-project');
    mkdirSync(realProjectDir);
    const realFile = join(realProjectDir, 'rate-table.ts');
    writeFileSync(realFile, GATED_FILE_CONTENT);
    const linkedCwd = join(tmpDir, 'linked-project');
    symlinkSync(realProjectDir, linkedCwd, 'junction');
    answerWithFileHistory();

    const throughLinkedCwd = await fileContextHandler.execute(
      claudeCodeRead({ file_path: join(linkedCwd, 'rate-table.ts') }, { cwd: linkedCwd, sessionId: 'sess-linked-cwd' })
    );
    const byRealPath = await fileContextHandler.execute(
      claudeCodeRead({ file_path: realFile }, { cwd: linkedCwd, sessionId: 'sess-linked-cwd-real-path' })
    );

    expectContextNotDeny(throughLinkedCwd);
    expectContextNotDeny(byRealPath);
  });

  it('never consults the smart tools containment gate', async () => {
    answerWithFileHistory();

    await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { platform: 'codex', sessionId: 'sess-codex' }));
    await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile, offset: 40, limit: 20 }, { sessionId: 'sess-targeted' }));
    await fileContextHandler.execute(claudeCodeRead({ file_path: testFile }, { sessionId: 'sess-markdown' }));
    fileReadGateSetting = 'false';
    await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { sessionId: 'sess-gate-off' }));
    expect(workspaceContainmentChecks).toEqual([]);

    fileReadGateSetting = 'true';
    const broadRead = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { sessionId: 'sess-gated' }));

    expectContextNotDeny(broadRead);
    expect(workspaceContainmentChecks).toEqual([]);
  });

  it('passes one-line and whole-file Reads of a large file', async () => {
    const repeats = Math.ceil((4 * LINE_COUNT_CHUNK_BYTES) / GATED_FILE_CONTENT.length);
    const largeFile = join(tmpDir, 'large.ts');
    writeFileSync(largeFile, GATED_FILE_CONTENT.repeat(repeats));
    const largeFileLineCount = GATED_FILE_LINE_COUNT * repeats;
    expect(statSync(largeFile).size).toBeGreaterThan(4 * LINE_COUNT_CHUNK_BYTES);
    answerWithFileHistory();

    const oneLine = await fileContextHandler.execute(
      claudeCodeRead({ file_path: largeFile, limit: 1 }, { sessionId: 'sess-large-one-line' })
    );
    const oneLineShort = await fileContextHandler.execute(
      claudeCodeRead({ file_path: largeFile, limit: largeFileLineCount - 1 }, { sessionId: 'sess-large-short' })
    );
    const everyLine = await fileContextHandler.execute(
      claudeCodeRead({ file_path: largeFile, limit: largeFileLineCount }, { sessionId: 'sess-large-every-line' })
    );

    expectContextNotDeny(oneLine);
    expectContextNotDeny(oneLineShort);
    expectContextNotDeny(everyLine);
  });

  it('does nothing for a code file under 1,500 bytes', async () => {
    const smallFile = join(tmpDir, 'small.ts');
    writeFileSync(smallFile, 'export const small = 1;\n');
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: smallFile }));

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does nothing when the file changed after its newest observation (#1719)', async () => {
    answerWithFileHistory(Date.now() - 3_600_000);

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expect(result).toEqual({ continue: true, suppressOutput: true });
  });

  it('does nothing when the worker call falls back', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((url: string | URL | Request) =>
      Promise.resolve(String(url).includes('/api/observations/by-file')
        ? new Response('unavailable', { status: 503 })
        : makeObservationsResponse([{ id: GATED_OBSERVATION_ID, created_at_epoch: Date.now() + 60_000 }]))
    );

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expect(result).toEqual({ continue: true, suppressOutput: true });
  });

  it('does nothing for a subagent Read', async () => {
    answerWithFileHistory();

    const result = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }, { agentId: 'subagent-1' }));

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('passes repeated whole-file Reads and dedupes only the extra context', async () => {
    answerWithFileHistory();

    const first = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));
    const second = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expectContextNotDeny(first);
    expect(second).toEqual({ continue: true, suppressOutput: true });
  });

  it('dedupes history after a broad Read without affecting a later targeted Read', async () => {
    answerWithFileHistory();

    const broadRead = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));
    const targeted = await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile, offset: 40, limit: 20 }));
    const targetedInFreshSession = await fileContextHandler.execute(
      claudeCodeRead({ file_path: gatedFile, offset: 40, limit: 20 }, { sessionId: 'sess-read-gate-fresh' })
    );

    expectContextNotDeny(broadRead);
    expect(targeted).toEqual({ continue: true, suppressOutput: true });
    expectContextNotDeny(targetedInFreshSession);
  });

  it('bounds the worker lookup with FILE_CONTEXT_WORKER_BUDGET_MS', async () => {
    answerWithFileHistory();

    await fileContextHandler.execute(claudeCodeRead({ file_path: gatedFile }));

    expect(workerFallbackCalls).toHaveLength(1);
    expect(workerFallbackCalls[0].url).toStartWith('/api/observations/by-file?');
    expect(workerFallbackCalls[0].method).toBe('GET');
    expect(workerFallbackCalls[0].body).toBeUndefined();
    expect(workerFallbackCalls[0].options).toEqual({ timeoutMs: FILE_CONTEXT_WORKER_BUDGET_MS });
  });
  it('gives the security types their own icons, not the unknown-type one', async () => {
    const newest = Date.now() + 60_000;
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => makeObservationsResponse([
      { id: 1, created_at_epoch: newest, type: 'security_alert', title: 'Key leaked' },
      { id: 2, created_at_epoch: newest, type: 'security_note', title: 'Key rotated' },
      { id: 3, created_at_epoch: newest, type: 'sensitive', title: 'Private detail' },
    ]));

    const result = await fileContextHandler.execute({
      sessionId: 'sess', cwd: tmpDir, toolName: 'Read', toolInput: { file_path: testFile },
    });

    const timeline = result.hookSpecificOutput!.additionalContext;
    for (const entry of ['🚨 Key leaked', '🔐 Key rotated', '🤫 Private detail']) expect(timeline).toContain(entry);
  });

  it('injects current-directory file evidence through the real indexed lookup', async () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.getOrCreateManualSession('test-project');
      store.storeObservation(session, 'test-project', {
        type: 'discovery', title: 'Current-directory evidence', subtitle: null,
        narrative: 'Read this file before.', facts: [], concepts: [],
        files_read: ['./test.md'], files_modified: [],
      }, 1, 0, Date.now() + 60_000);
      fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (url: string | URL | Request) => {
        const query = new URL(String(url));
        const observations = getObservationsByFilePath(store.db, query.searchParams.getAll('path'), {
          projects: ['test-project'],
        });
        return Response.json({ observations, count: observations.length });
      });
      const result = await fileContextHandler.execute({
        sessionId: 'dot-evidence', cwd: tmpDir, toolName: 'Read', toolInput: { file_path: testFile },
      });
      expect(result.hookSpecificOutput?.additionalContext).toContain('Current-directory evidence');
    } finally {
      store.close();
    }
  });

  it('skips file context lookup for Code Mode REPL inner tool calls (repl_ tool_use_id)', async () => {
    const result = await fileContextHandler.execute({
      sessionId: 'repl-inner-session',
      platform: 'claude-code',
      cwd: tmpDir,
      toolName: 'Read',
      toolUseId: 'repl_1f0c0a11-7045-4e26-9d4b-2b9f4e4b8d0f',
      toolInput: { file_path: testFile },
    });

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(workerFallbackCalls).toHaveLength(0);
  });

  it('skips file context lookup for Code Mode REPL inner tool calls (toolu_cc_ tool_use_id)', async () => {
    const result = await fileContextHandler.execute({
      sessionId: 'repl-inner-cc-session',
      platform: 'claude-code',
      cwd: tmpDir,
      toolName: 'Read',
      toolUseId: 'toolu_cc_1f0c0a11-7045-4e26-9d4b-2b9f4e4b8d0f',
      toolInput: { file_path: testFile },
    });

    expect(result).toEqual({ continue: true, suppressOutput: true });
    expect(workerFallbackCalls).toHaveLength(0);
  });

  it('still queries file context for a normal Claude Code Read whose tool_use_id is not a REPL inner call', async () => {
    fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
      observations: [{
        id: 101,
        type: 'discovery',
        title: 'Normal model read context',
        created_at_epoch: Date.now() + 60_000,
        memory_session_id: 'sess-normal',
        files_read: JSON.stringify([testFile]),
        files_modified: '[]',
      }],
      count: 1,
    }));

    const result = await fileContextHandler.execute({
      sessionId: 'normal-read-session',
      platform: 'claude-code',
      cwd: tmpDir,
      toolName: 'Read',
      toolUseId: 'toolu_01ABC123',
      toolInput: { file_path: testFile },
    });

    expect(result.hookSpecificOutput?.additionalContext).toContain('Normal model read context');
  });

});
