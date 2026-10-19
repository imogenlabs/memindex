import { expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const source = readFileSync('integrations/openclaw/install.sh', 'utf8').replace(/main "\$@"\s*$/, '');
const names = ['MEMINDEX_DATA_DIR', 'AGENT_MEM_DATA_DIR', 'CLAUDE_MEM_DATA_DIR'];

it.each(['environment', 'settings', 'nested legacy settings', 'previous environment', 'legacy environment', 'default'])(
  'prints the worker secret from the resolved data directory: %s', variant => {
    const root = path.resolve('.scratch/auth-tests');
    mkdirSync(root, { recursive: true });
    const home = mkdtempSync(path.join(root, 'openclaw-installer-'));
    const defaultDir = path.join(home, '.memindex');
    const customDir = path.join(home, 'custom memory');
    mkdirSync(defaultDir);
    mkdirSync(customDir);
    const defaultSecret = '11'.repeat(32);
    const customSecret = '22'.repeat(32);
    writeFileSync(path.join(defaultDir, 'worker-secret'), defaultSecret, { mode: 0o600 });
    writeFileSync(path.join(customDir, 'worker-secret'), customSecret, { mode: 0o600 });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, TERM: 'dumb' };
    for (const name of names) delete env[name];
    if (variant === 'environment') {
      env.MEMINDEX_DATA_DIR = '~/custom memory';
      env.AGENT_MEM_DATA_DIR = defaultDir;
      env.CLAUDE_MEM_DATA_DIR = defaultDir;
      writeFileSync(path.join(defaultDir, 'settings.json'), JSON.stringify({ MEMINDEX_DATA_DIR: defaultDir }));
    } else if (variant === 'previous environment') {
      env.AGENT_MEM_DATA_DIR = customDir;
      env.CLAUDE_MEM_DATA_DIR = defaultDir;
    } else if (variant === 'legacy environment') {
      env.CLAUDE_MEM_DATA_DIR = customDir;
    } else if (variant !== 'default') {
      const settings = variant === 'settings'
        ? { MEMINDEX_DATA_DIR: '~/custom memory' }
        : { env: { 'CLAUDE_MEM_DATA_DIR': '~/custom memory' } };
      writeFileSync(path.join(defaultDir, 'settings.json'), '\uFEFF' + JSON.stringify(settings));
    }
    const result = spawnSync('bash', ['-c', source + '\nAI_PROVIDER=claude; print_completion_summary'], {
      env, encoding: 'utf8', timeout: 10_000,
    });
    expect(result.status, result.stderr).toBe(0);
    const expectedSecret = variant === 'default' ? defaultSecret : customSecret;
    expect(result.stdout).toContain(`http://localhost:38777/#worker-secret=${expectedSecret}`);
    if (variant !== 'default') expect(result.stdout).not.toContain(`#worker-secret=${defaultSecret}`);
  },
);
