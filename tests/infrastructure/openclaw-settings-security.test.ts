import { afterEach, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const installer = join(import.meta.dir, '../../integrations/openclaw/install.sh');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, dirname(root)); });

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'memindex-settings-security-'));
  roots.push(root);
  const home = join(root, 'home');
  mkdirSync(home);
  const script = join(root, 'steps.sh');
  const source = readFileSync(installer, 'utf8').replace(/^main "\$@"\s*$/m, '');
  writeFileSync(script, source + '\nsetup_ai_provider\nwrite_settings\n');
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync('bash', [script, '--non-interactive', ...args], {
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: root, TERM: 'dumb', MEMINDEX_DATA_DIR: join(root, 'data'), ...env },
    cwd: root, encoding: 'utf8', timeout: 10_000,
  });
  return { root, home, run };
}

for (const existing of [false, true]) {
  it(`writes provider settings privately (${existing ? 'existing permissive file' : 'fresh install'})`, () => {
    const { home, run } = fixture();
    const directory = join(home, '.memindex');
    const file = join(directory, 'settings.json');
    if (existing) {
      mkdirSync(directory, { mode: 0o755 });
      writeFileSync(file, '{}', { mode: 0o644 });
      chmodSync(directory, 0o755);
      chmodSync(file, 0o644);
    }
    const result = run(['--provider', 'gemini'], { MEMINDEX_GEMINI_API_KEY: 'fixture-provider-key' });
    expect(result.status).toBe(0);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
}

for (const provider of ['gemini', 'openrouter']) {
  it(`accepts the ${provider} provider key from the environment`, () => {
    const { home, run } = fixture();
    const keyName = `MEMINDEX_${provider.toUpperCase()}_API_KEY`;
    const result = run(['--provider', provider], { [keyName]: 'fixture-provider-key' });
    expect(result.status).toBe(0);
    const settings = JSON.parse(readFileSync(join(home, '.memindex/settings.json'), 'utf8'));
    expect(settings[keyName]).toBe('fixture-provider-key');
    expect(result.stdout + result.stderr).not.toContain('fixture-provider-key');
  });
}

it('accepts a provider key file without putting the key in arguments', () => {
  const { root, home, run } = fixture();
  const file = join(root, 'key');
  writeFileSync(file, 'fixture-provider-key\n', { mode: 0o600 });
  const result = run(['--provider', 'openrouter', '--api-key-file', file]);
  expect(result.status).toBe(0);
  expect(JSON.parse(readFileSync(join(home, '.memindex/settings.json'), 'utf8')).MEMINDEX_OPENROUTER_API_KEY).toBe('fixture-provider-key');
});

for (const args of [['--api-key', 'fixture-provider-key'], ['--api-key=fixture-provider-key']]) {
  it(`refuses the secret-bearing ${args[0].split('=')[0]} argument`, () => {
    const { run } = fixture();
    const result = run(['--provider', 'openrouter', ...args]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('--api-key-file');
    expect(result.stdout + result.stderr).not.toContain('fixture-provider-key');
  });
}
