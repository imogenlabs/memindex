import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

it('timeline prefers the current environment port, then the legacy port, over settings', () => {
  const root = mkdtempSync(join(tmpdir(), 'timeline-legacy-port-'));
  try {
    const data = join(root, '.memindex');
    mkdirSync(data);
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: '51234' }));
    const markdown = readFileSync('plugin/skills/timeline-report/SKILL.md', 'utf8');
    const snippet = markdown.match(/```bash\n([\s\S]*?)```/)![1];
    const env: NodeJS.ProcessEnv = {
      ...process.env, HOME: root, USERPROFILE: root, MEMINDEX_DATA_DIR: data, AGENT_MEM_WORKER_PORT: '50001',
    };
    delete env.MEMINDEX_WORKER_PORT;
    for (const [modernPort, expected] of [[undefined, '50001'], ['52345', '52345']]) {
      const child = spawnSync('bash', ['-c', snippet + '\nprintf "%s" "$WORKER_PORT"'], {
        env: { ...env, ...(modernPort ? { MEMINDEX_WORKER_PORT: modernPort } : {}) }, encoding: 'utf8',
      });
      expect({ status: child.status, stderr: child.stderr, stdout: child.stdout }).toEqual({
        status: 0, stderr: '', stdout: expected!,
      });
    }
  } finally {
    removeTree(root, tmpdir());
  }
});
