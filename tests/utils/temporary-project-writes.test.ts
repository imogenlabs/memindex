// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

let root: string;
let plain: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'memindex-temporary-project-')));
  plain = path.join(root, 'scratch-session');
  mkdirSync(plain);
});

afterAll(() => { if (root) removeTree(root, tmpdir()); });

// A fresh process prevents other suites' module doubles and settings caches
// from replacing the real project resolver.
function resolve(cwd: string, env: Record<string, string> = {}, platform = process.platform) {
  const result = Bun.spawnSync({
    cmd: [process.execPath, '--eval', `
      const { getProjectWriteContextAsync, getProjectContextAsync } = await import('./src/utils/project-name.ts');
      const cwd = ${JSON.stringify(cwd)};
      console.log(JSON.stringify({
        write: await getProjectWriteContextAsync(cwd, ${JSON.stringify(platform)}),
        read: await getProjectContextAsync(cwd, ${JSON.stringify(platform)}),
      }));
    `],
    cwd: path.resolve(import.meta.dir, '../..'),
    env: { ...process.env, MEMINDEX_PROJECT_NAME_SOURCE: 'path', MEMINDEX_PROJECT_ENVIRONMENTS: '[]', ...env },
    stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.exitCode).toBe(0);
  return JSON.parse(new TextDecoder().decode(result.stdout).trim());
}

describe('temporary folder project writes', () => {
  it('saves an unmarked temporary child under unknown-project and reads its old folder alias', () => {
    const context = resolve(plain);
    expect(context.write.primary).toBe('unknown-project');
    expect(context.write.allProjects).toContain('scratch-session');
    expect(context.read.allProjects).toContain('scratch-session');
    expect(context.read.allProjects).toContain('unknown-project');
  });

  it.each(['.memindex-project', '.memindex.json'])('keeps a %s marker authoritative inside temporary storage', marker => {
    const marked = path.join(root, `marked-${marker.slice(1)}`);
    const nested = path.join(marked, 'nested');
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(marked, marker), '{}\n');
    expect(resolve(nested).write.primary).toBe(`marked-${marker.slice(1)}`);
  });

  it('keeps a real Git repository name under a temporary root', () => {
    const repo = path.join(root, 'inventory');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
    expect(resolve(repo).write.primary).toBe('inventory');
  });

  it('keeps a configured project environment authoritative', () => {
    const context = resolve(plain, {
      MEMINDEX_PROJECT_ENVIRONMENTS: JSON.stringify([{ name: 'chosen-project', patterns: [plain] }]),
    });
    expect(context.write.primary).toBe('chosen-project');
    expect(context.write.keySource).toBe('environment');
  });

  it('keeps a non-temporary folder basename even when it starts with tmp', () => {
    expect(resolve('/nonexistent-project-fixtures/tmp-inventory').write.primary).toBe('tmp-inventory');
  });

  it.skipIf(process.platform === 'win32')('includes os.tmpdir itself and its physical root through a symlink', () => {
    const physical = path.join(root, 'physical-temp');
    const alias = path.join(root, 'temporary-alias');
    mkdirSync(path.join(physical, 'nested'), { recursive: true });
    symlinkSync(physical, alias, 'dir');
    const env = { TMPDIR: alias };
    expect(resolve(alias, env).write.primary).toBe('unknown-project');
    expect(resolve(physical, env).write.primary).toBe('unknown-project');
    expect(resolve(path.join(physical, 'nested'), env).write.primary).toBe('unknown-project');
  });

  it.each(['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'])('includes the system root %s itself and descendants', temporaryRoot => {
    expect(resolve(temporaryRoot).write.primary).toBe('unknown-project');
    expect(resolve(`${temporaryRoot}/session/deep`).write.primary).toBe('unknown-project');
    expect(resolve(`${temporaryRoot}-outside/plain`).write.primary).toBe('plain');
  });

  it('compares Windows TEMP and TMP paths without case and respects folder boundaries', () => {
    const env = { TEMP: 'C:\\Users\\Fixture\\Temp', TMP: 'D:\\Scratch' };
    expect(resolve('c:\\users\\FIXTURE\\temp\\session', env, 'win32').write.primary).toBe('unknown-project');
    expect(resolve('d:/SCRATCH', env, 'win32').write.primary).toBe('unknown-project');
    expect(resolve('C:/Users/Fixture/Temp-outside/plain', env, 'win32').write.primary).toBe('plain');
  });
});
