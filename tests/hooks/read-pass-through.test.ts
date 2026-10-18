// Run with Vitest. The repository's Bun suite has its own file-context tests;
// do not load Vitest's Node runner into Bun's process-global mock registry.
if (typeof Bun === 'undefined') {
  const { describe, it, expect, beforeEach, afterEach, vi } = await import('vitest');
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const history = () => ({ observations: [{
    id: 42, memory_session_id: 'past-session', title: 'Prior change', type: 'change',
    created_at_epoch: Date.now() + 60_000, files_read: '[]', files_modified: '["large.ts"]',
  }], count: 1 });
  const worker = vi.fn();
  const memory = vi.fn();
  const claim = vi.fn();
  vi.doMock('../../src/shared/worker-utils.js', () => ({
    executeWithWorkerFallback: worker, isWorkerFallback: () => false,
  }));
  vi.doMock('../../src/cli/handlers/memory-search.js', () => ({ memorySearchHandler: { execute: memory } }));
  vi.doMock('../../src/cli/handlers/file-context-dedupe.js', () => ({ claimFileContextInjection: claim }));
  vi.doMock('../../src/utils/logger.js', () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }));
  vi.doMock('../../src/shared/should-track-project.js', () => ({ shouldTrackProject: () => true }));
  vi.doMock('../../src/shared/hook-settings.js', () => ({ loadFromFileOnce: () => ({ MEMINDEX_FILE_READ_GATE_ENABLED: 'true' }) }));
  vi.doMock('../../src/utils/project-name.js', () => ({
    getProjectContext: () => ({ allProjects: ['fixture'] }), resolveHookProjectPath: (cwd: string) => cwd,
  }));
  vi.doMock('../../src/services/hooks/runtime-selector.js', () => ({ resolveRuntimeContext: () => ({ runtime: 'worker' }) }));
  // These dependencies belong only to the old deny path. Make that path eligible
  // so the regressions fail against the old handler, independent of this machine.
  vi.doMock('../../src/services/smart-file-read/tree-sitter-bin-path.js', () => ({ isTreeSitterCliAvailable: () => true }));
  vi.doMock('../../src/services/smart-file-read/workspace-path.js', () => ({ resolveWithinWorkspace: async () => undefined }));
  vi.doMock('../../src/cli/handlers/session-init.js', () => ({ isQwenCodeHookEvent: () => false }));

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
    worker.mockReset().mockImplementation(async () => history());
    memory.mockReset().mockResolvedValue({});
    claim.mockReset().mockReturnValue(true);
  });
  afterEach(() => { vi.useRealTimers(); });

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
      vi.useFakeTimers();
      let release!: (value: any) => void;
      (stage === 'memory' ? memory : worker).mockImplementation(() => new Promise(resolve => { release = resolve; }));
      const pending = fileContextHandler.execute(input({ file_path: file, offset: 1, limit: 10_000 }));
      await vi.advanceTimersByTimeAsync(FILE_CONTEXT_WORKER_BUDGET_MS);
      expectUntouched(await pending);
      release(stage === 'memory' ? {} : history());
      await vi.advanceTimersByTimeAsync(0);
      // A discarded late lookup must not mark unseen history as already shown.
      expect(claim).not.toHaveBeenCalled();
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
}

export {};
