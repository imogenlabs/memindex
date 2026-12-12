import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

test.skipIf(process.platform === 'win32')('the Gemini verification example exports one isolated memory folder and port to all commands', () => {
  const guide = readFileSync('docs/public/gemini-cli/setup.mdx', 'utf8').split('## Verify')[1].split('## Troubleshooting')[0];
  const code = guide.match(/```bash\n([\s\S]*?)```/)?.[1];
  expect(code).toBeDefined();
  const root = mkdtempSync(join(tmpdir(), 'gemini-guide-'));
  try {
    // Inspect the environment of each documented command without starting a worker.
    const script = `npx() { printf '%s|%s|%s\\n' "$*" "$MEMINDEX_DATA_DIR" "$MEMINDEX_WORKER_PORT"; }; gemini() { npx gemini; };\n${code}`;
    const child = Bun.spawnSync(['/bin/bash', '-c', script], { cwd: root, env: { HOME: root, PATH: '/usr/bin:/bin' }, stdout: 'pipe', stderr: 'pipe' });
    expect(child.exitCode).toBe(0);
    const rows = child.stdout.toString().trim().split('\n').filter(line => line.includes('|'));
    expect(rows.length).toBeGreaterThanOrEqual(4);
    const settings = rows.map(row => row.split('|').slice(1));
    // bash reports $PWD by its real path (macOS temp folders live under /var -> /private/var).
    const realRoot = realpathSync(root);
    expect(settings.every(([data, port]) => data.startsWith(realRoot + '/') && port === '38701')).toBe(true);
    expect(rows.some(row => row.startsWith('gemini|'))).toBe(true);
    expect(rows.some(row => row.startsWith('memindex start|'))).toBe(true);
    expect(rows.some(row => row.startsWith('memindex status|'))).toBe(true);
  } finally { removeTree(root, tmpdir()); }
});
