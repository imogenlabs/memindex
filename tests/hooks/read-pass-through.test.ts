import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as workerUtils from '../../src/shared/worker-utils.js';
import * as dedupe from '../../src/cli/handlers/file-context-dedupe.js';
import * as projectTracking from '../../src/shared/should-track-project.js';
import * as runtime from '../../src/services/hooks/runtime-selector.js';
import { memorySearchHandler } from '../../src/cli/handlers/memory-search.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { resolveDbPath } from '../../src/shared/paths.js';

const realClaim = dedupe.claimFileContextInjection;
let worker: ReturnType<typeof spyOn>;
let memory: ReturnType<typeof spyOn>;
let claim: ReturnType<typeof spyOn>;
let tracking: ReturnType<typeof spyOn>;
let selectedRuntime: ReturnType<typeof spyOn>;
let previousDataDir: string | undefined;

const history = () => ({ observations: [{
  id: 42, memory_session_id: 'past-session', title: 'Prior change', type: 'change',
  created_at_epoch: Date.now() + 60_000, files_read: '[]', files_modified: '["large.ts"]',
}], count: 1 });
const { fileContextHandler, FILE_CONTEXT_WORKER_BUDGET_MS } = await import('../../src/cli/handlers/file-context.js');
const { claudeCodeAdapter } = await import('../../src/cli/adapters/claude-code.js');
const { codexAdapter } = await import('../../src/cli/adapters/codex.js');
let cwd: string;
let file: string;
const lines = Array.from({ length: 10_000 }, (_, i) => `export const line${i + 1} = ${i + 1}; // full requested content`);

function input(toolInput: Record<string, unknown>, platform = 'claude-code') {
  return { sessionId: 'read-session', cwd, platform, toolName: 'Read', toolInput };
}

function expectUntouched(result: Awaited<ReturnType<typeof fileContextHandler.execute>>) {
  expect(result.continue).not.toBe(false);
  expect(result.decision).not.toBe('block');
  expect(result.exitCode ?? 0).toBe(0);
  const formatted = claudeCodeAdapter.formatOutput(result) as { hookSpecificOutput?: Record<string, unknown> };
  const output = formatted.hookSpecificOutput;
  expect(output?.permissionDecision).toBeUndefined();
  expect(output?.permissionDecisionReason).toBeUndefined();
  expect(output?.updatedInput).toBeUndefined();
  return output;
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'read-pass-through-'));
  file = join(cwd, 'large.ts');
  writeFileSync(file, lines.join('\n') + '\n');
  previousDataDir = process.env.MEMINDEX_DATA_DIR;
  process.env.MEMINDEX_DATA_DIR = join(cwd, 'data');
  worker = spyOn(workerUtils, 'executeWithWorkerFallback').mockImplementation(async () => history());
  memory = spyOn(memorySearchHandler, 'execute').mockResolvedValue({});
  claim = spyOn(dedupe, 'claimFileContextInjection').mockReturnValue(true);
  tracking = spyOn(projectTracking, 'shouldTrackProject').mockReturnValue(true);
  selectedRuntime = spyOn(runtime, 'resolveRuntimeContext').mockReturnValue({ runtime: 'worker' });
});
afterEach(() => {
  worker.mockRestore();
  memory.mockRestore();
  claim.mockRestore();
  tracking.mockRestore();
  selectedRuntime.mockRestore();
  if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = previousDataDir;
  removeTree(cwd, tmpdir());
});

describe('Read remains native', () => {
  it.each(['claude-code', 'codex', 'kimi', 'qoder'])('never denies a broad Read on %s', async platform => {
    const result = await fileContextHandler.execute(input({ file_path: file }, platform));
    expect(expectUntouched(result)?.additionalContext).toContain('Prior change');
    const codex = codexAdapter.formatOutput(result) as { hookSpecificOutput?: Record<string, unknown> };
    expect(codex.hookSpecificOutput?.permissionDecision).toBeUndefined();
    expect(codex.hookSpecificOutput?.updatedInput).toBeUndefined();
  });

  it.each([{}, { offset: 1, limit: 10_000 }, { offset: 137, limit: 8_000 },
    { offset: '137', limit: '8000' }, { offset: 0, limit: 0 }])('preserves the input window %j', async window => {
    const toolInput = Object.freeze({ file_path: file, ...window });
    const original = { ...toolInput };
    expectUntouched(await fileContextHandler.execute(input(toolInput)));
    expect(toolInput).toEqual(original);
  });

  it('lets the Read through when the history lookup throws', async () => {
    worker.mockRejectedValue(new Error('lookup failed'));
    expectUntouched(await fileContextHandler.execute(input({ file_path: file, offset: 1, limit: 10_000 })));
  });

  it('lets the Read through when the memory hook throws', async () => {
    memory.mockRejectedValue(new Error('memory hook failed'));
    expectUntouched(await fileContextHandler.execute(input({ file_path: file, offset: 1, limit: 10_000 })));
  });

  it.each(['memory', 'history'])('releases a stalled %s lookup within the shared budget', async stage => {
    let releaseMemory!: (value: {}) => void;
    let releaseHistory!: (value: ReturnType<typeof history>) => void;
    let historyStarted!: () => void;
    const started = new Promise<void>(resolve => { historyStarted = resolve; });
    memory.mockImplementation(() => new Promise(resolve => { releaseMemory = resolve; }));
    worker.mockImplementation(() => {
      historyStarted();
      return new Promise(resolve => { releaseHistory = resolve; });
    });
    const deadlines: Array<() => void> = [];
    const realSetTimeout = globalThis.setTimeout;
    const timer = spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
      if (delay === FILE_CONTEXT_WORKER_BUDGET_MS) deadlines.push(() => callback(...args));
      return realSetTimeout(callback, delay, ...args);
    });
    try {
      const pending = fileContextHandler.execute(input({ file_path: file, offset: 1, limit: 10_000 }));
      if (stage === 'history') {
        releaseMemory({});
        await started;
      }
      // Fire the hook's actual deadline callback; no sleeps or global fake timers.
      // Memory and history must share this one deadline, without restarting it.
      expect(deadlines).toHaveLength(1);
      deadlines[0]();
      expect(await pending).toEqual({ continue: true, suppressOutput: true });
      if (stage === 'memory') releaseMemory({});
      else releaseHistory(history());
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(claim).not.toHaveBeenCalled();
      worker.mockResolvedValue(history());
      memory.mockResolvedValue({});
      expect(expectUntouched(await fileContextHandler.execute(input({ file_path: file })))?.additionalContext)
        .toContain('Prior change');
    } finally {
      timer.mockRestore();
    }
  });

  it.each(['cold', 'cached'])('returns a no-op within the deadline with a locked %s claim database', async connection => {
    claim.mockImplementation(realClaim);
    worker.mockResolvedValue(history());
    mkdirSync(process.env.MEMINDEX_DATA_DIR!, { recursive: true });
    const locked = new Database(resolveDbPath());
    const files = Array.from({ length: 10 }, (_, i) => join(cwd, `locked-${i}.ts`));
    for (const path of files) writeFileSync(path, lines.join('\n'));
    try {
      locked.run('PRAGMA journal_mode = WAL');
      locked.run('CREATE TABLE lock_fixture (id INTEGER)');
      if (connection === 'cached') realClaim('read-session', file, Date.now());
      // Hold the real write lock until execute returns, so a blocked event loop
      // cannot accidentally release it by firing a timer in this process.
      locked.run('BEGIN IMMEDIATE');
      const started = performance.now();
      const result = await fileContextHandler.execute(input({ filePaths: files }));
      const elapsed = performance.now() - started;
      expect(elapsed).toBeLessThan(FILE_CONTEXT_WORKER_BUDGET_MS);
      expect(result).toEqual({ continue: true, suppressOutput: true });
      locked.run('ROLLBACK');
      // Contention must not consume any timeline's claim.
      for (const path of files) {
        expect(expectUntouched(await fileContextHandler.execute(input({ file_path: path })))?.additionalContext)
          .toContain('Prior change');
        expect(await fileContextHandler.execute(input({ file_path: path })))
          .toEqual({ continue: true, suppressOutput: true });
      }
    } finally {
      if (locked.inTransaction) locked.run('ROLLBACK');
      locked.close();
    }
  }, 120_000); // Broken code can wait five seconds per claim, across ten files.

  it('keeps capped-out history available for a later standalone Read', async () => {
    claim.mockImplementation(realClaim);
    const observationEpoch = Date.now() + 60_000;
    const files = ['first.ts', 'second.ts', 'third.ts'].map(name => join(cwd, name));
    for (const path of files) writeFileSync(path, lines.join('\n'));
    worker.mockImplementation(async (url: string) => {
      const paths = new URL(url, 'http://fixture').searchParams.getAll('path');
      const index = files.findIndex(path => paths.includes(path));
      return { observations: Array.from({ length: 15 }, (_, i) => ({
        ...history().observations[0], created_at_epoch: observationEpoch,
        id: index * 100 + i, memory_session_id: `past-${i}`,
        title: `file-${index}-row-${i} ` + 'x'.repeat(160),
      })), count: 15 };
    });
    const broad = expectUntouched(await fileContextHandler.execute(input({ filePaths: files })))?.additionalContext as string;
    expect(broad.length).toBeLessThanOrEqual(8_000);
    expect(broad).toContain('file-0-row-14');
    expect(broad).toContain('file-1-row-14');
    expect(broad).not.toContain('file-2-row-14');
    const later = expectUntouched(await fileContextHandler.execute(input({ file_path: files[2] })))?.additionalContext;
    expect(later).toContain('file-2-row-0');
    expect(later).toContain('file-2-row-14');
    const repeated = await fileContextHandler.execute(input({ file_path: files[2] }));
    expect(repeated).toEqual({ continue: true, suppressOutput: true });
  });

  it('caps the total context for ten files with oversized titles', async () => {
    worker.mockImplementation(async () => ({ observations: Array.from({ length: 40 }, (_, i) => ({
      ...history().observations[0], id: i, memory_session_id: `past-${i}`, title: 'x'.repeat(10_000),
    })) }));
    const result = await fileContextHandler.execute(input({ filePaths: Array(10).fill(file) }));
    const text = expectUntouched(result)?.additionalContext as string;
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThanOrEqual(8_000);
    expect(claim.mock.calls.length).toBeLessThan(10);
  });

  it('bounds memory context while discarding permission and replacement fields', async () => {
    memory.mockResolvedValue({ continue: false, hookSpecificOutput: {
      additionalContext: '<memindex-retrieved-data>' + 'x'.repeat(20_000) + '\n</memindex-retrieved-data>',
      permissionDecision: 'deny', updatedInput: { offset: 1, limit: 1 },
    } });
    const text = expectUntouched(await fileContextHandler.execute(input({ file_path: file })))?.additionalContext as string;
    expect(text.length).toBeLessThanOrEqual(8_000);
    expect(text).toContain('<memindex-retrieved-data>');
    expect(text.endsWith('</memindex-retrieved-data>')).toBe(true);
  });

  it('returns the entire requested range on all 20 broad reads of a large file', async () => {
    let surfaced = false;
    claim.mockImplementation(() => { const first = !surfaced; surfaced = true; return first; });
    for (let i = 0; i < 20; i++) {
      // Repeat in one session, including full-file and broad interior ranges.
      const requested = Object.freeze({ file_path: file, offset: i % 2 ? 251 : 1, limit: i % 2 ? 9_000 : 10_000 });
      const result = await fileContextHandler.execute(input(requested));
      expectUntouched(result);
      // Emulate the host: honor any replacement/denial before executing native
      // Read. This checks actual fixture lines, rather than only hook metadata.
      const output = result.hookSpecificOutput;
      if (output?.permissionDecision === 'deny') throw new Error('Read denied');
      const effective = { ...requested, ...output?.updatedInput };
      const actual = readFileSync(effective.file_path, 'utf8').split('\n')
        .slice(effective.offset - 1, effective.offset - 1 + effective.limit);
      expect(actual).toEqual(lines.slice(requested.offset - 1, requested.offset - 1 + requested.limit));
      expect(actual).toHaveLength(requested.limit);
    }
  });
});
