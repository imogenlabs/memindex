import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

it('timeline uses the legacy environment data folder for its database and port settings', () => {
  const root = mkdtempSync(join(tmpdir(), 'timeline-legacy-data-'));
  try {
    const data = join(root, 'legacy data');
    const modern = join(root, 'modern data');
    for (const [dir, port] of [[data, '51234'], [modern, '52345']]) {
      mkdirSync(dir);
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ MEMINDEX_WORKER_PORT: port }));
    }
    const markdown = readFileSync('plugin/skills/timeline-report/SKILL.md', 'utf8');
    const snippet = markdown.match(/```bash\n([\s\S]*?)```/)![1];
    const env = { ...process.env, HOME: root, USERPROFILE: root, AGENT_MEM_DATA_DIR: data };
    for (const key of ['MEMINDEX_DATA_DIR', 'MEMINDEX_WORKER_PORT', 'AGENT_MEM_WORKER_PORT']) delete env[key];
    for (const [modernDir, expectedData, expectedPort] of [[undefined, data, '51234'], [modern, modern, '52345']]) {
      const child = spawnSync('bash', ['-c', snippet + '\nprintf "%s\\n%s\\n%s" "$WORKER_PORT" "$TIMELINE_DB_PATH" "$WORKER_DATA_DIR"'], {
        env: { ...env, ...(modernDir ? { MEMINDEX_DATA_DIR: modernDir } : {}) }, encoding: 'utf8',
      });
      expect({ status: child.status, stderr: child.stderr, stdout: child.stdout }).toEqual({
        status: 0, stderr: '', stdout: `${expectedPort}\n${join(expectedData!, 'memindex.db')}\n${expectedData}`,
      });
    }
  } finally {
    removeTree(root, tmpdir());
  }
});
