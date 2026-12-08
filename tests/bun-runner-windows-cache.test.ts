import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import type { spawnSync } from 'node:child_process';

const BUN_RUNNER_PATH = join(import.meta.dir, '..', 'plugin', 'scripts', 'bun-runner.js');

function loadFindBun(deps: {
  IS_WINDOWS: boolean;
  dirname: typeof win32.dirname;
  existsSync: (path: string) => boolean;
  homedir: () => string;
  join: typeof win32.join;
  readFileSync: (path: string, encoding: string) => string;
  writeFileSync: (path: string, data: string, options?: { mode?: number }) => void;
  mkdirSync: (path: string, options?: { recursive?: boolean; mode?: number }) => void;
  expandHome: (path: string) => string;
  process: { env: NodeJS.ProcessEnv; cwd: () => string };
  spawnSync: typeof spawnSync;
}): () => string | null {
  const source = readFileSync(BUN_RUNNER_PATH, 'utf-8');
  const findBunSource = source.slice(
    source.indexOf('function findBun() {'),
    source.indexOf('\nfunction isPluginDisabledInClaudeSettings() {'),
  );
  const factory = new Function(
    'deps',
    `const { IS_WINDOWS, dirname, existsSync, homedir, join, readFileSync, writeFileSync, mkdirSync, expandHome, process, spawnSync } = deps;\n${findBunSource}\nreturn findBun;`,
  ) as (d: typeof deps) => () => string | null;
  return factory(deps);
}

describe('bun-runner.js Windows Bun path cache', () => {
  it('reuses a cached where.exe hit on the next hook process', () => {
    let cachedPath = '';
    let whereCalls = 0;
    const bunPath = 'C:\\scoop\\shims\\bun.exe';
    const env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\scoop\\shims', BUN_INSTALL: 'old', BUN: 'old-bun' };
    const findBun = loadFindBun({
      IS_WINDOWS: true,
      dirname: win32.dirname,
      existsSync: (p: string) => p === bunPath,
      homedir: () => 'C:\\Users\\fixture',
      join: win32.join,
      readFileSync: (filePath: string) => {
        if (filePath !== win32.join('C:\\Users\\fixture', '.memindex', 'run', 'bun-path')) throw new Error('ENOENT');
        if (!cachedPath) throw new Error('ENOENT');
        return cachedPath;
      },
      writeFileSync: (_filePath: string, data: string) => { cachedPath = data.trim(); },
      mkdirSync: () => {},
      expandHome: (p: string) => p,
      process: { env, cwd: () => 'C:\\project' },
      spawnSync: (() => {
        whereCalls += 1;
        return { status: 0, stdout: `${bunPath}\r\n`, stderr: '' };
      }) as unknown as typeof spawnSync,
    });

    expect(findBun()).toBe(bunPath);
    expect(whereCalls).toBe(1);
    expect(findBun()).toBe(bunPath);
    expect(whereCalls).toBe(1);
    env.PATH = 'C:\\new';
    findBun();
    expect(whereCalls).toBe(2);
    env.BUN_INSTALL = 'new';
    findBun();
    expect(whereCalls).toBe(3);
    env.BUN = 'new-bun';
    findBun();
    expect(whereCalls).toBe(4);
  });
});
