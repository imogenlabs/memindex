import { describe, it, expect, beforeEach, afterEach, mock, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { win32 } from 'node:path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { setIngestContext, ingestObservation } from '../../src/services/worker/http/shared.js';
import { logger } from '../../src/utils/logger.js';

describe('ingestObservation dual-write to tool_uses', () => {
  let store: SessionStore | undefined;
  let queued: Array<{ sessionDbId: number; data: any }>;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(() => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'dataIn').mockImplementation(() => {}),
    ];

    queued = [];
    store = new SessionStore(new Database(':memory:'));

    setIngestContext({
      sessionManager: {
        queueObservation: async (sessionDbId: number, data: any) => {
          queued.push({ sessionDbId, data });
        },
      } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: { broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: mock(async () => {}),
    });
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    store?.close();
    store = undefined;
  });

  const payload = (overrides: Record<string, unknown> = {}) => ({
    contentSessionId: 'content-session-1',
    toolName: 'Read',
    toolInput: { file_path: '/tmp/a.ts' },
    toolResponse: { ok: true },
    cwd: '/workspace/memindex',
    toolUseId: 'toolu_dual_01',
    ...overrides,
  });

  it('writes a tool_uses row AND still queues the observation', async () => {
    const result = await ingestObservation(payload());
    expect(result.ok).toBe(true);

    expect(queued).toHaveLength(1);
    expect(queued[0].data.tool_name).toBe('Read');
    expect(queued[0].data.toolUseId).toBe('toolu_dual_01');

    const rows = store!.queryToolUses({ contentSessionId: 'content-session-1' });
    expect(rows).toHaveLength(1);
    expect(rows[0].tool_name).toBe('Read');
    expect(JSON.parse(rows[0].tool_input!)).toEqual({ file_path: '/tmp/a.ts' });
    expect(JSON.parse(rows[0].tool_response!)).toEqual({ ok: true });
    expect(rows[0].session_db_id).toBe(queued[0].sessionDbId);
    expect(rows[0].observation_id).toBeNull();
  });

  it('skips deleted session replay before writing tool I/O or queuing an observation', async () => {
    store!.db.prepare(`INSERT INTO deleted_sessions (content_session_id, platform_source, project, deleted_at_epoch, reason)
      VALUES ('content-session-1', 'claude', 'proj', 1752969600000, 'user')`).run();
    expect(await ingestObservation(payload())).toEqual({ ok: true, status: 'skipped', reason: 'session_deleted' });
    expect(queued).toHaveLength(0);
    expect(store!.queryToolUses({ contentSessionId: 'content-session-1' })).toHaveLength(0);
    expect(store!.db.query('SELECT COUNT(*) AS n FROM sdk_sessions').get()).toEqual({ n: 0 });
  });

  it('does not duplicate on replay of the same tool_use_id', async () => {
    await ingestObservation(payload());
    await ingestObservation(payload());

    expect(store!.queryToolUses({ contentSessionId: 'content-session-1' })).toHaveLength(1);
    expect(queued).toHaveLength(2);
  });

  it('skips the backup row when no tool_use_id is available, but still ingests', async () => {
    const result = await ingestObservation(payload({ toolUseId: undefined }));

    expect(result.ok).toBe(true);
    expect(queued).toHaveLength(1);
    expect(store!.queryToolUses({})).toHaveLength(0);
  });

  it('stores the Receipt OR join keys when a stamper supplies them', async () => {
    await ingestObservation(payload({
      orGenerationId: 'gen-xyz',
      orSessionId: 'job:content-session-1',
    }));

    const [row] = store!.queryToolUses({});
    expect(row.or_generation_id).toBe('gen-xyz');
    expect(row.or_session_id).toBe('job:content-session-1');
  });

  it('does not back up or re-observe memindex\'s own disclosure tools (no recursion)', async () => {
    await ingestObservation(payload({
      toolName: 'mcp__memindex__get_tool_uses',
      toolUseId: 'toolu_recursive',
    }));

    expect(queued).toHaveLength(0);
    expect(store!.queryToolUses({})).toHaveLength(0);
  });

  it('does not back up or re-observe new progressive tools under normalized MCP names', async () => {
    for (const toolName of ['mem_search', 'mcp__mcp_search__mem_search', 'mcp__mcp-search__mem_search', 'mcp__memindex_remote__get_summaries']) {
      const result = await ingestObservation(payload({ toolName }));
      expect(result).toEqual({ ok: true, status: 'skipped', reason: 'memory_retrieval' });
    }
    expect(queued).toHaveLength(0);
    expect(store!.queryToolUses({})).toHaveLength(0);
  });

  it('retains save_memory write receipts while suppressing duplicate notes and paid observers', async () => {
    const generator = mock(async () => {});
    setIngestContext({
      sessionManager: { queueObservation: mock(() => { throw new Error('must not re-observe saved notes'); }) } as any,
      dbManager: { getSessionStore: () => store } as any,
      eventBroadcaster: { broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: generator,
    });
    for (const toolName of ['save_memory', 'mcp__mcp_search__save_memory']) {
      const result = await ingestObservation(payload({ toolName, toolUseId: `write-${toolName}` }));
      expect(result).toEqual({ ok: true, status: 'skipped', reason: 'explicit_memory_write' });
    }
    expect(generator).not.toHaveBeenCalled();
    expect(store!.queryToolUses({})).toHaveLength(2);
    expect(store!.db.prepare('SELECT count(*) AS n FROM observations').get()).toEqual({ n: 0 });
  });

  it('still backs up another MCP server\'s generic search tool', async () => {
    await ingestObservation(payload({
      toolName: 'mcp__notion__search',
      toolUseId: 'toolu_notion',
    }));

    expect(store!.queryToolUses({})).toHaveLength(1);
  });

  it('queues the observation even if the backup write throws', async () => {
    setIngestContext({
      sessionManager: {
        queueObservation: async (sessionDbId: number, data: any) => { queued.push({ sessionDbId, data }); },
      } as any,
      dbManager: {
        getSessionStore: () => new Proxy(store as any, {
          get(target, prop) {
            if (prop === 'upsertToolUse') return () => { throw new Error('disk full'); };
            const value = (target as any)[prop];
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
      } as any,
      eventBroadcaster: { broadcastObservationQueued: mock(() => {}) } as any,
      ensureGeneratorRunning: mock(async () => {}),
    });

    const result = await ingestObservation(payload());

    expect(result.ok).toBe(true);
    expect(queued).toHaveLength(1);
  });

  it('skips a late raw write when DELETE commits after a stale post-capture check', async () => {
    const originalCheck = store!.isSessionDeleted.bind(store);
    let checks = 0;
    store!.isSessionDeleted = (contentSessionId, platform, memorySessionId) => {
      checks++;
      const deleted = originalCheck(contentSessionId, platform, memorySessionId);
      if (checks === 2) {
        const row = store!.db.prepare('SELECT id, memory_session_id FROM sdk_sessions WHERE content_session_id = ?')
          .get(contentSessionId) as { id: number; memory_session_id: string };
        store!.db.transaction(() => {
          store!.db.prepare(`INSERT INTO deleted_sessions (content_session_id, platform_source, memory_session_id, project, deleted_at_epoch, reason) VALUES (?, ?, ?, 'project', 1, 'user')`).run(contentSessionId, platform!, row.memory_session_id);
          store!.db.prepare('DELETE FROM sdk_sessions WHERE id = ?').run(row.id);
        }).immediate();
        return false; // Simulate the preflight result observed before DELETE.
      }
      return deleted;
    };

    const result = await ingestObservation(payload({ toolUseId: 'toolu_late_01' }));
    expect(checks).toBeGreaterThanOrEqual(2);
    expect(result).toEqual({ ok: true, status: 'skipped', reason: 'session_deleted' });
    expect(store!.queryToolUses({ contentSessionId: 'content-session-1' })).toHaveLength(0);
    expect(queued).toHaveLength(0);
  });

  it('captures source files whose name contains session-memory while still skipping session-memory/ metadata paths', async () => {
    const sourceResult = await ingestObservation(payload({
      toolUseId: 'toolu_session_source',
      toolName: 'Read',
      toolInput: { file_path: '/tmp/proj/session-memory.ts' },
    }));
    const testsResult = await ingestObservation(payload({
      toolUseId: 'toolu_session_tests',
      toolName: 'Read',
      toolInput: { file_path: '/tmp/proj/session-memory-tests/index.ts' },
    }));
    const indexResult = await ingestObservation(payload({
      toolUseId: 'toolu_index',
      toolName: 'Read',
      toolInput: { file_path: '/tmp/proj/index.ts' },
    }));

    expect(sourceResult).toMatchObject({ ok: true });
    expect(sourceResult).not.toHaveProperty('status', 'skipped');
    expect(testsResult).toMatchObject({ ok: true });
    expect(testsResult).not.toHaveProperty('status', 'skipped');
    expect(indexResult).toMatchObject({ ok: true });
    expect(indexResult).not.toHaveProperty('status', 'skipped');

    for (const metadataPath of ['session-memory/summary.md', win32.join('C:\\Users\\dev', 'session-memory', 'summary.md')]) {
      const skipped = await ingestObservation(payload({
        toolUseId: 'toolu_metadata',
        toolName: 'Read',
        toolInput: { file_path: metadataPath },
      }));
      expect(skipped).toEqual({ ok: true, status: 'skipped', reason: 'session_memory_meta' });
    }

    const rows = store!.queryToolUses({ contentSessionId: 'content-session-1', orderBy: 'date_asc' });
    expect(rows.map(row => row.tool_use_id)).toEqual(['toolu_session_source', 'toolu_session_tests', 'toolu_index']);
  });
});
