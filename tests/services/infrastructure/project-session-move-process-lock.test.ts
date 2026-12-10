import { expect, it, spyOn } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { ChromaMcpManager } from '../../../src/services/sync/ChromaMcpManager.js';
import { moveProjectSessions } from '../../../src/services/infrastructure/ProjectSessionMove.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

it('refuses another process retry or reversal until the original search patch finishes', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'move-process-lock-'));
  const settings = path.join(root, 'settings.json');
  writeFileSync(settings, JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'true' }));
  const store = new SessionStore(path.join(root, 'memindex.db'));
  const sessionId = store.createSDKSession('process-content', 'source', 'prompt');
  store.ensureMemorySessionIdRegistered(sessionId, 'process-session');
  const { id } = store.db.query(`INSERT INTO user_prompts
    (session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
    VALUES (?, 'process-content', 1, 'Indexed prompt', '2026-01-01', 1) RETURNING id`).get(sessionId) as { id: number };
  let searchProject = 'source';
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const transport = spyOn(ChromaMcpManager, 'getInstance').mockReturnValue({
    callTool: async (tool: string, args: any) => {
      if (tool === 'chroma_get_documents') return {
        ids: [`prompt_${id}`], metadatas: [{ sqlite_id: id, doc_type: 'user_prompt', project: searchProject }],
      };
      if (tool === 'chroma_update_documents') {
        entered.resolve();
        await release.promise;
        searchProject = args.metadatas[0].project;
      }
      return {};
    },
  } as any);
  async function otherProcess(pairs: string[][]) {
    const child = Bun.spawn([process.execPath, '--preload', './tests/preload.ts', '-e', `
      import { moveProjectSessions } from './src/services/infrastructure/ProjectSessionMove.ts';
      const results = [];
      for (const [from, to] of ${JSON.stringify(pairs)}) {
        try {
          await moveProjectSessions({ from, to, sessionIds: ['process-session'], dryRun: false, dataDirectory: ${JSON.stringify(root)} });
          results.push({ applied: true });
        } catch (error) { results.push({ error: error.message }); }
      }
      console.log(JSON.stringify(results));
    `], { cwd: process.cwd(), env: process.env, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    if (exit !== 0) throw new Error(`Child failed: ${stderr}`);
    return JSON.parse(stdout.trim().split('\n').at(-1)!);
  }
  const forward = moveProjectSessions({ from: 'source', to: 'destination', sessionIds: ['process-session'], dryRun: false, dataDirectory: root });
  try {
    await entered.promise;
    // The second process needs no search transport; it must stop before SQLite changes.
    writeFileSync(settings, JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'false' }));
    const results = await otherProcess([['source', 'destination'], ['destination', 'source']]);
    expect(results).toEqual([
      { error: expect.stringMatching(/move.*in progress/i) },
      { error: expect.stringMatching(/move.*in progress/i) },
    ]);
    expect(store.db.query('SELECT project FROM sdk_sessions WHERE id = ?').get(sessionId)).toEqual({ project: 'destination' });
    release.resolve();
    await forward;
    expect(searchProject).toBe('destination');
    expect(await otherProcess([['destination', 'source']])).toEqual([{ applied: true }]);
    expect(store.db.query('SELECT project FROM sdk_sessions WHERE id = ?').get(sessionId)).toEqual({ project: 'source' });
  } finally {
    release.resolve();
    await forward;
    transport.mockRestore();
    store.close();
    removeTree(root, tmpdir());
  }
});
