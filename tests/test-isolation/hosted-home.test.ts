import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

// A blanket HOME ban breaks hosted runners; a blanket temp exemption would
// instead allow account configs whenever the fake home lives under system temp.
for (const broadTemp of [false, true]) {
  test(`allows a checkout inside HOME while protecting account configs (${broadTemp ? 'ancestor temp' : 'nested runner roots'})`, () => {
    const root = mkdtempSync(join(tmpdir(), 'hosted-home-'));
    try {
      const home = join(root, 'account');
      const checkout = join(home, 'work', 'checkout');
      const roots = [checkout, broadTemp ? root : join(home, 'system-temp'), join(home, 'runner-temp'),
        join(home, 'tool-cache'), join(home, 'tmp'), join(home, 'temp')];
      for (const dir of [...roots, join(checkout, 'tests'), join(home, 'elsewhere')]) mkdirSync(dir, { recursive: true });
      const configs = ['.claude', '.codex', '.gemini', '.agents', '.memindex', '.agent-mem',
        '.config', 'Library', 'AppData'];
      for (const dir of configs) {
        mkdirSync(join(home, dir));
        writeFileSync(join(home, dir, 'settings'), 'account data');
      }
      writeFileSync(join(home, '.gitconfig'), 'account settings');
      const preload = join(checkout, 'tests', 'preload.ts');
      writeFileSync(preload, readFileSync(join(import.meta.dir, '../preload.ts')));
      mkdirSync(join(checkout, 'src/shared'), { recursive: true });
      writeFileSync(join(checkout, 'src/shared/claude-fallback-readiness-override.ts'),
        readFileSync(join(import.meta.dir, '../../src/shared/claude-fallback-readiness-override.ts')));
      const env = { ...process.env, HOME: home, USERPROFILE: home,
        TMPDIR: roots[1], TMP: roots[4], TEMP: roots[5],
        RUNNER_TEMP: roots[2], RUNNER_TOOL_CACHE: roots[3],
        // cwd and runner metadata must not be mistaken for the checkout root.
        GITHUB_WORKSPACE: join(home, 'elsewhere'), BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
      delete env.MEMINDEX_TEST_FORBIDDEN_HOME;
      delete env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR;
      delete env.MEMINDEX_DATA_DIR;
      delete env.AGENT_MEM_DATA_DIR;
      const child = Bun.spawnSync([process.execPath, '-e', `
        import assert from 'node:assert/strict';
        import fs from 'node:fs';
        import { join } from 'node:path';
        await import(${JSON.stringify(preload)});
        for (const root of ${JSON.stringify(roots)}) {
          fs.mkdirSync(join(root, '.agents'), { recursive: true });
          const file = join(root, '.agents', 'fixture');
          fs.writeFileSync(file, 'sync');
          await fs.promises.appendFile(file, '-promise');
          await Bun.write(file, 'allowed');
          assert.equal(fs.readFileSync(file, 'utf8'), 'allowed');
        }
        const home = ${JSON.stringify(home)};
        for (const dir of ${JSON.stringify(configs)}) {
          assert.throws(() => fs.writeFileSync(join(home, dir, 'settings'), 'changed'), /test tried to write.*real home/);
          assert.throws(() => fs.mkdirSync(join(home, dir, 'new')), /test tried to write.*real home/);
          assert.equal(fs.readFileSync(join(home, dir, 'settings'), 'utf8'), 'account data');
        }
        for (const target of ['.gitconfig', 'elsewhere/new', 'work/checkout-sibling/new', 'runner-temp-sibling/new']) {
          assert.throws(() => fs.writeFileSync(join(home, target), 'changed'), /test tried to write.*real home/);
        }
        for (const root of ${JSON.stringify(roots)}) {
          const alias = join(root, 'config-link');
          fs.symlinkSync(join(home, '.claude'), alias, 'junction');
          assert.throws(() => fs.writeFileSync(join(alias, 'settings'), 'changed'), /test tried to write.*real home/);
          assert.throws(() => fs.mkdirSync(join(alias, 'new', 'deep'), { recursive: true }), /test tried to write.*real home/);
        }
        assert.equal(fs.readFileSync(join(home, '.gitconfig'), 'utf8'), 'account settings');
      `], { cwd: join(home, 'elsewhere'), env, stdout: 'pipe', stderr: 'pipe', timeout: 10_000 });
      expect(child.stderr.toString()).toBe('');
      expect(child.exitCode).toBe(0);
      for (const root of roots) expect(readFileSync(join(root, '.agents', 'fixture'), 'utf8')).toBe('allowed');
      for (const dir of configs) expect(readFileSync(join(home, dir, 'settings'), 'utf8')).toBe('account data');
    } finally { removeTree(root, tmpdir()); }
  });
}
