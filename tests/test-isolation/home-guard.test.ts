import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const repo = join(import.meta.dir, '../..');
const preload = process.env.MEMINDEX_GUARD_PRELOAD || './tests/preload.ts';
const accountConfigVars = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'GROK_HOME', 'KIMI_CODE_HOME', 'XDG_CONFIG_HOME',
  'HERMES_HOME', 'OPENCLAW_HOME', 'OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_PATH', 'OPENCODE_CONFIG_DIR',
  'DSH_HOME', 'PI_CODING_AGENT_DIR', 'PI_CONFIG_DIR', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME',
  'APPDATA', 'LOCALAPPDATA', 'ZDOTDIR', 'GIT_CONFIG_GLOBAL'];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'home-guard-'));
  const home = join(root, 'account');
  for (const name of ['.gemini/config/hooks.json', '.claude/settings.json', '.codex/config.toml', '.agents/skills/user/SKILL.md']) {
    const file = join(home, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, name === '.gemini/config/hooks.json'
      ? JSON.stringify({ memindex: { BeforeAgent: [{ command: 'bun /old/plugin/scripts/worker-service.cjs hook antigravity-cli session-init' }] } })
      : 'user settings');
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  delete env.MEMINDEX_TEST_FORBIDDEN_HOME;
  delete env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;
  delete env.MEMINDEX_DATA_DIR;
  delete env.AGENT_MEM_DATA_DIR;
  return { root, home, env };
}
function listing(root: string): unknown {
  return readdirSync(root).sort().map(name => {
    const file = join(root, name);
    const stat = statSync(file);
    return [name, stat.mtimeMs, stat.isDirectory() ? listing(file) : readFileSync(file, 'utf8')];
  });
}

test('repair lifecycle uses a temporary home and leaves seeded account configs unchanged', () => {
  const f = fixture();
  try {
    const before = listing(f.home);
    const config = join(f.root, 'bunfig.toml');
    writeFileSync(config, `[test]\npreload = [${JSON.stringify(resolve(repo, preload))}]\n`);
    const lifecycle = join(repo, 'tests/npx-cli/disabled-skills-lifecycle.test.ts');
    const child = Bun.spawnSync([process.execPath, '-e', `
      import assert from 'node:assert/strict';
      import { homedir } from 'node:os';
      await import(${JSON.stringify(preload)});
      const result = Bun.spawnSync([process.execPath, 'test', '--config', ${JSON.stringify(config)}, ${JSON.stringify(lifecycle)}], {
        cwd: ${JSON.stringify(f.root)},
        env: { ...process.env, MEMINDEX_SKILL_FIXTURE_CHILD: ${JSON.stringify(lifecycle)} }
      });
      assert.equal(result.exitCode, 0, result.stderr.toString());
      assert.notEqual(homedir(), ${JSON.stringify(f.home)});
      assert.equal(require('node:os').homedir(), homedir());
    `], { cwd: repo, env: f.env, stdout: 'pipe', stderr: 'pipe', timeout: 60_000 });
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    expect(listing(f.home)).toEqual(before);
  } finally { removeTree(f.root, tmpdir()); }
});

const writers: Record<string, string> = {
  writeFileSync: `fs.writeFileSync(target, 'changed')`,
  appendFileSync: `fs.appendFileSync(target, 'changed')`,
  absentFile: `fs.writeFileSync(target + '.tmp', 'changed')`,
  mkdirSync: `fs.mkdirSync(target + '.dir')`,
  copyFileSync: `fs.copyFileSync(source, target)`,
  cpSync: `fs.cpSync(source, target)`,
  renameSync: `fs.renameSync(source, target)`,
  symlinkSync: `fs.symlinkSync(source, target + '.link')`,
  hardlinkEscape: `fs.linkSync(target, source + '.hard'); fs.writeFileSync(source + '.hard', 'changed')`,
  openSync: `fs.closeSync(fs.openSync(target, 'w'))`,
  fdMetadata: `const fd = fs.openSync(target, 'r'); try { fs.futimesSync(fd, new Date(0), new Date(0)); } finally { fs.closeSync(fd); }`,
  relativeDescriptor: `process.chdir(account); const fd = fs.openSync('.gemini/config/hooks.json', 'r'); process.chdir(fixtureRoot); try { fs.futimesSync(fd, new Date(0), new Date(0)); } finally { fs.closeSync(fd); }`,
  relativeHandle: `process.chdir(account); const handle = await promises.open('.gemini/config/hooks.json', 'r'); process.chdir(fixtureRoot); try { await handle.utimes(new Date(0), new Date(0)); } finally { await handle.close(); }`,
  handleMetadata: `const handle = await promises.open(target, 'r'); try { await handle.utimes(new Date(0), new Date(0)); } finally { await handle.close(); }`,
  callback: `await new Promise((resolve, reject) => fs.writeFile(target, 'changed', e => e ? reject(e) : resolve(null)))`,
  promises: `await fs.promises.writeFile(target, 'changed')`,
  promisesModule: `await promises.appendFile(target, 'changed')`,
  promisesMkdir: `await promises.mkdir(target + '.dir')`,
  promisesCopy: `await promises.copyFile(source, target)`,
  promisesRename: `await promises.rename(source, target)`,
  promisesOpen: `await (await promises.open(target, 'w')).close()`,
  stream: `await new Promise((resolve, reject) => { const s = fs.createWriteStream(target); s.on('error', reject); s.on('finish', resolve); s.end('changed'); })`,
  bunWrite: `await Bun.write(target, 'changed')`,
  bunFileWrite: `await Bun.file(target).write('changed')`,
  bunWriter: `const writer = Bun.file(target).writer(); writer.write('changed'); await writer.end()`,
  symlinkAncestor: `fs.mkdirSync(link + '/new/deep', { recursive: true })`,
  symlinkDotDot: `fs.writeFileSync(link + '/../.gemini/config/hooks.json', 'changed')`,
  normalizedPath: `fs.writeFileSync(target + '/../hooks.json', 'changed')`,
  fileURL: `fs.writeFileSync(new URL('file://' + target), 'changed')`,
  bufferPath: `fs.writeFileSync(Buffer.from(target), 'changed')`,
};
for (const [name, operation] of Object.entries(writers)) {
  test(`refuses ${name} under the account home before changing any file`, () => {
    const f = fixture();
    try {
      const before = listing(f.home);
      const child = Bun.spawnSync([process.execPath, '-e', `
        import assert from 'node:assert/strict';
        import fs from 'node:fs';
        import promises from 'node:fs/promises';
        const target = ${JSON.stringify(join(f.home, '.gemini/config/hooks.json'))};
        const account = ${JSON.stringify(f.home)};
        const fixtureRoot = ${JSON.stringify(f.root)};
        const source = ${JSON.stringify(join(f.root, 'source'))};
        const link = ${JSON.stringify(join(f.root, 'link'))};
        fs.writeFileSync(source, 'new');
        fs.symlinkSync(${JSON.stringify(join(f.home, '.gemini'))}, link);
        await import(${JSON.stringify(preload)});
        let refusal;
        try { ${operation}; } catch (error) { refusal = error; }
        assert.match(String(refusal), /test tried to write.*real home/);
      `], { cwd: repo, env: f.env, stdout: 'pipe', stderr: 'pipe', timeout: 10_000 });
      expect(child.stderr.toString()).toBe('');
      expect(child.exitCode).toBe(0);
      expect(listing(f.home)).toEqual(before);
    } finally { removeTree(f.root, tmpdir()); }
  });
}

test('isolates account config overrides and Git hooks while preserving explicit fixture homes', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.home, '.gitconfig'), '[core]\n  hooksPath = /account-only-hooks\n');
    const before = listing(f.home);
    const child = Bun.spawnSync([process.execPath, '-e', `
      import assert from 'node:assert/strict';
      import { join } from 'node:path';
      import { homedir } from 'node:os';
      import { spawnSync } from 'node:child_process';
      await import(${JSON.stringify(preload)});
      for (const key of ${JSON.stringify(accountConfigVars)}) {
        assert.equal(process.env[key], undefined, key);
      }
      assert.equal(process.env.MEMINDEX_DATA_DIR.startsWith(${JSON.stringify(f.home)}), false);
      assert.equal(process.env.AGENT_MEM_DATA_DIR, undefined);
      const git = spawnSync('git', ['config', '--global', '--get', 'core.hooksPath'], { encoding: 'utf8' });
      assert.equal(git.status, 1, git.stderr);
      assert.equal(git.stdout, '');
      const fixtureHome = ${JSON.stringify(join(f.root, 'explicit-home'))};
      process.env.HOME = fixtureHome;
      assert.equal(homedir(), fixtureHome);
    `], { cwd: repo, env: { ...f.env, MEMINDEX_DATA_DIR: join(f.home, '.memindex'), AGENT_MEM_DATA_DIR: join(f.home, '.agent-mem'), ...Object.fromEntries(accountConfigVars.map(key => [key, join(f.home, key)])) }, stdout: 'pipe', stderr: 'pipe' });
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    expect(listing(f.home)).toEqual(before);
  } finally { removeTree(f.root, tmpdir()); }
});

test('clears config overrides that reach the account home through a symlink', () => {
  const f = fixture();
  try {
    const child = Bun.spawnSync([process.execPath, '-e', `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      const alias = ${JSON.stringify(join(f.root, 'alias'))};
      fs.symlinkSync(${JSON.stringify(f.home)}, alias);
      process.env.CLAUDE_CONFIG_DIR = alias + '/.claude';
      await import(${JSON.stringify(preload)});
      assert.equal(process.env.CLAUDE_CONFIG_DIR, undefined);
    `], { cwd: repo, env: f.env, stdout: 'pipe', stderr: 'pipe' });
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
  } finally { removeTree(f.root, tmpdir()); }
});

test('a caught account-home write refusal still fails the test run', () => {
  const f = fixture();
  try {
    const before = listing(f.home);
    const config = join(f.root, 'bunfig.toml');
    const probe = join(f.root, 'caught-write.test.ts');
    writeFileSync(config, `[test]\npreload = [${JSON.stringify(resolve(repo, preload))}]\n`);
    writeFileSync(probe, `import { test } from 'bun:test'; import fs from 'node:fs';
      test('caught write', () => { try { fs.writeFileSync(${JSON.stringify(join(f.home, '.gemini/config/hooks.json'))}, 'changed'); } catch {} });`);
    const child = Bun.spawnSync([process.execPath, 'test', '--config', config, probe],
      { cwd: f.root, env: f.env, stdout: 'pipe', stderr: 'pipe' });
    expect(child.exitCode).not.toBe(0);
    expect(child.stderr.toString()).toContain('write(s) into the real home');
    expect(listing(f.home)).toEqual(before);
  } finally { removeTree(f.root, tmpdir()); }
});

test('repair uses fixture paths for project and system hook migration', () => {
  const f = fixture();
  try {
    const shim = join(f.root, 'preload.ts');
    const config = join(f.root, 'bunfig.toml');
    const lifecycle = join(repo, 'tests/npx-cli/disabled-skills-lifecycle.test.ts');
    const enterprise = process.platform === 'darwin' ? '/Library/Application Support/Cursor/hooks.json'
      : process.platform === 'linux' ? '/etc/cursor/hooks.json' : join(process.env.ProgramData || 'C:\\ProgramData', 'Cursor/hooks.json');
    writeFileSync(shim, `await import(${JSON.stringify(resolve(repo, preload))});
      const fs = require('node:fs'); const exists = fs.existsSync;
      fs.existsSync = path => { if (path === ${JSON.stringify(enterprise)}) throw new Error('repair probed a system config'); return exists(path); };`);
    writeFileSync(config, `[test]\npreload = [${JSON.stringify(shim)}]\n`);
    const result = Bun.spawnSync([process.execPath, 'test', '--config', config, lifecycle], {
      cwd: f.root, env: { ...f.env, MEMINDEX_SKILL_FIXTURE_CHILD: lifecycle }, stdout: 'pipe', stderr: 'pipe',
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    expect(result.exitCode).toBe(0);
  } finally { removeTree(f.root, tmpdir()); }
});

test('persistent worker fixtures use a disposable home outside the OS temp directory', () => {
  const f = fixture();
  try {
    const config = join(f.root, 'bunfig.toml');
    writeFileSync(config, `[test]\npreload = [${JSON.stringify(resolve(repo, preload))}]\n`);
    const result = Bun.spawnSync([process.execPath, 'test', '--config', config,
      join(repo, 'tests/services/worker-restart-foreign.test.ts'),
      '--test-name-pattern', 'leaves a worker on a real folder running and says why', '--timeout', '30000'], {
      cwd: f.root, env: f.env, stdout: 'pipe', stderr: 'pipe', timeout: 40_000,
    });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    expect(result.exitCode).toBe(0);
  } finally { removeTree(f.root, tmpdir()); }
}, 40_000);
