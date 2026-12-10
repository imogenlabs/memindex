import { expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { moveProjectSessions, parseProjectMoveApplyArgs, runProjectMoveSessionsCommand } from '../../../src/services/infrastructure/ProjectSessionMove.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

it('the documented receipt recovery works when the original plan filesystem is unwritable', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'move-recovery-guide-'));
  const originalDirectory = path.join(root, 'original');
  const writable = path.join(root, 'writable');
  mkdirSync(originalDirectory);
  mkdirSync(writable);
  writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ MEMINDEX_CHROMA_ENABLED: 'false' }));
  const store = new SessionStore(path.join(root, 'memindex.db'));
  const originalPlan = path.join(originalDirectory, 'session-move-plan.json');
  const contents = JSON.stringify({ from: 'a', to: 'b', sessions: [{ memorySessionId: 'recover', classification: 'move' }] });
  writeFileSync(originalPlan, contents);
  try {
    const id = store.createSDKSession('recover', 'a', 'prompt');
    store.ensureMemorySessionIdRegistered(id, 'recover');
    await moveProjectSessions({ from: 'a', to: 'b', sessionIds: ['recover'], dryRun: false, dataDirectory: root });
    chmodSync(originalDirectory, 0o500);
    const guide = readFileSync(path.resolve('docs/cli.md'), 'utf8').split('#### Apply a session move plan')[1].split('### 5.21')[0];
    const recipe = [...guide.matchAll(/```sh\n([\s\S]*?)```/g)].map(match => match[1]).find(block => block.startsWith('cp '));
    // Follow the old rerun-only advice when there is no copy example. It must
    // fail on the actual receipt reservation, rather than on a wording check.
    const commands = (recipe ?? 'npx memindex projects move --plan session-move-plan.json --apply').trim().split('\n');
    let receiptPath: string | undefined;
    for (const command of commands) {
      const words = command.trim().split(/\s+/).map(word => word.replace('/writable', writable));
      if (words[0] === 'cp') {
        const copy = Bun.spawnSync(['cp', words[1], words[2]], { cwd: originalDirectory });
        expect(copy.exitCode).toBe(0);
      } else {
        expect(words.slice(0, 4)).toEqual(['npx', 'memindex', 'projects', 'move']);
        const args = parseProjectMoveApplyArgs(words.slice(4));
        const result = await runProjectMoveSessionsCommand({
          planPath: path.resolve(originalDirectory, args.planPath), apply: args.apply, dataDirectory: root,
        }, (async () => { throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }); }) as any);
        receiptPath = result.receiptPath;
      }
    }
    expect(path.dirname(receiptPath!)).toBe(writable);
    expect(readFileSync(path.join(writable, 'session-move-plan.json'), 'utf8')).toBe(contents);
    const receipt = JSON.parse(readFileSync(receiptPath!, 'utf8'));
    expect(receipt.sessions[0]).toMatchObject({ memorySessionId: 'recover', classification: 'move' });
  } finally {
    chmodSync(originalDirectory, 0o700);
    store.close();
    removeTree(root, tmpdir());
  }
});
