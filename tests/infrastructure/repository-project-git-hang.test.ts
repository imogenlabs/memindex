// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

const projectNameModule = join(import.meta.dir, '../../src/utils/project-name.ts');
let root: string;
let worktree: string;
let realGit: string;

describe.skipIf(process.platform === 'win32')('async repository identity with a hanging Git config query', () => {
  beforeAll(() => {
    const executable = Bun.which('git');
    if (!executable) throw new Error('Git is required for the repository identity fixture');
    realGit = realpathSync(executable);
    root = realpathSync(mkdtempSync(join(tmpdir(), 'memindex-repository-git-hang-')));
    const seed = join(root, 'seed');
    const bare = join(root, 'inventory.git');
    worktree = join(root, 'repair-stock');
    mkdirSync(seed);
    const git = (cwd: string, ...args: string[]) => execFileSync(realGit, [
      '-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', ...args,
    ], { stdio: 'pipe', timeout: 15000 });
    git(seed, 'init', '-q');
    git(seed, 'commit', '--allow-empty', '-qm', 'fixture');
    git(root, 'clone', '--bare', '-q', seed, bare);
    git(bare, 'worktree', 'add', '-q', '-b', 'repair-stock', worktree);

    const shim = join(root, 'shim');
    mkdirSync(shim);
    const gitShim = join(shim, 'git');
    writeFileSync(gitShim, `#!/bin/sh
for argument in "$@"; do
  if [ "$argument" = config ]; then
    printf 'config reached\\n' >> "$MEMINDEX_GIT_CONFIG_HIT"
    exec /bin/sleep 60
  fi
done
exec "$MEMINDEX_REAL_GIT" "$@"
`);
    chmodSync(gitShim, 0o755);
  });

  afterAll(() => {
    if (root) removeTree(root, tmpdir());
  });

  for (const api of ['getProjectContextAsync', 'getProjectWriteContextAsync'] as const) {
    it(`${api} keeps the event loop responsive while common-directory Git config times out`, () => {
      const marker = join(root, `${api}.config-hit`);
      const dataDirectory = join(root, `${api}-data`);
      mkdirSync(dataDirectory);
      const script = `
        const { existsSync } = await import('node:fs');
        const module = await import(${JSON.stringify(projectNameModule)});
        let last = Date.now(), worstGap = 0;
        const ticker = setInterval(() => {
          const now = Date.now();
          worstGap = Math.max(worstGap, now - last);
          last = now;
        }, 20);
        await new Promise(resolve => setTimeout(resolve, 40));
        const started = Date.now();
        try {
          const context = await module[${JSON.stringify(api)}](${JSON.stringify(worktree)});
          worstGap = Math.max(worstGap, Date.now() - last);
          console.log(JSON.stringify({
            elapsed: Date.now() - started, worstGap, primary: context.primary,
            configReached: existsSync(${JSON.stringify(marker)}),
          }));
        } finally {
          clearInterval(ticker);
        }
      `;
      const result = spawnSync(process.execPath, ['-e', script], {
        encoding: 'utf8', timeout: 25000, killSignal: 'SIGKILL',
        env: {
          ...process.env,
          PATH: `${join(root, 'shim')}${delimiter}${process.env.PATH ?? ''}`,
          MEMINDEX_REAL_GIT: realGit,
          MEMINDEX_GIT_CONFIG_HIT: marker,
          MEMINDEX_DATA_DIR: dataDirectory,
          MEMINDEX_PROJECT_NAME_SOURCE: 'path',
          MEMINDEX_PROJECT_ENVIRONMENTS: '',
        },
      });
      expect(result.status, `${result.error ?? ''}\n${result.stderr}`).toBe(0);
      const output = JSON.parse(result.stdout.trim().split('\n').pop() ?? '') as {
        elapsed: number; worstGap: number; primary: string; configReached: boolean;
      };
      expect(output.configReached).toBe(true);
      expect(existsSync(marker)).toBe(true);
      expect(output.elapsed).toBeGreaterThanOrEqual(4500);
      expect(output.worstGap).toBeLessThan(500);
    }, 35000);
  }
});
