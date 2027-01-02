// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

let root: string;
let plain: string;
const directChildren: string[] = [];

function directChild(prefix: string): string {
  const child = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  directChildren.push(child);
  return child;
}

beforeAll(() => {
  root = directChild('tmp');
  plain = path.join(root, 'named-folder');
  mkdirSync(plain);
});

afterAll(() => { for (const child of directChildren) removeTree(child, tmpdir()); });

// A fresh process prevents other suites' module doubles and settings caches
// from replacing the real project resolver.
function resolve(cwd: string, env: Record<string, string> = {}, platform = process.platform) {
  const result = Bun.spawnSync({
    cmd: [process.execPath, '--eval', `
      const { getProjectWriteContextAsync, getProjectContextAsync, getProjectContext, getProjectName, getPathModeProjectContextAsync } = await import('./src/utils/project-name.ts');
      const cwd = ${JSON.stringify(cwd)};
      console.log(JSON.stringify({
        write: await getProjectWriteContextAsync(cwd, ${JSON.stringify(platform)}),
        read: await getProjectContextAsync(cwd, ${JSON.stringify(platform)}),
        syncRead: getProjectContext(cwd, ${JSON.stringify(platform)}),
        name: getProjectName(cwd, ${JSON.stringify(platform)}),
        pathRead: await getPathModeProjectContextAsync(cwd, ${JSON.stringify(platform)}),
      }));
    `],
    cwd: path.resolve(import.meta.dir, '../..'),
    env: { ...process.env, MEMINDEX_PROJECT_NAME_SOURCE: 'path', MEMINDEX_PROJECT_ENVIRONMENTS: '[]', ...env },
    stdout: 'pipe', stderr: 'pipe',
  });
  expect(result.exitCode).toBe(0);
  return JSON.parse(new TextDecoder().decode(result.stdout).trim());
}

describe('T3 Code chats started without a project', () => {
  it('saves every chat folder under one project, and leaves its neighbors alone', () => {
    const home = path.join(root, 't3-home');
    const env = { T3CODE_HOME: home };
    const chat = (...parts: string[]) => { const dir = path.join(home, ...parts); mkdirSync(dir, { recursive: true }); return dir; };
    expect(resolve(chat('scratch', '2027-01-02-first-chat-a9eaf5d8'), env).write.primary).toBe('t3-code-chats');
    expect(resolve(chat('scratch', '2027-01-03-second-chat-b1c2d3e4', 'src'), env).write.primary).toBe('t3-code-chats');
    expect(resolve(chat('projects', 'my-app'), env).write.primary).toBe('my-app');
    expect(resolve(chat('scratch-notes'), env).write.primary).toBe('scratch-notes');
  });

  it('keeps the name of a git repository inside a chat folder', () => {
    const home = path.join(root, 't3-git');
    const repo = path.join(home, 'scratch', '2027-01-02-chat-a9eaf5d8', 'real-repo');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    expect(resolve(repo, { T3CODE_HOME: home }).write.primary).toBe('real-repo');
  });
});

describe('temporary folder project writes', () => {
  it('saves an unmarked mkdtemp direct child under unknown-project', () => {
    expect(resolve(root).write.primary).toBe('unknown-project');
  });

  it('keeps the basename of temp/child/named-folder', () => {
    expect(resolve(plain).write.primary).toBe('named-folder');
  });

  it('preserves the base read scope and primary for a temporary child', () => {
    const context = resolve(root);
    const name = path.basename(root);
    const expected = { primary: name, parent: null, isWorktree: false,
      isSubmodule: false, allProjects: [name], keySource: 'path' };
    expect(context.read).toEqual(expected);
    expect(context.write.allProjects).toEqual([name]);
    expect(context.syncRead).toEqual(expected);
    expect(context.pathRead).toEqual(expected);
    expect(context.name).toBe(name);
  });

  it.each(['.memindex-project', '.memindex.json'])('keeps a %s marker authoritative inside temporary storage', marker => {
    const marked = directChild(`marked-${marker.slice(1)}-`);
    const nested = path.join(marked, 'nested');
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(marked, marker), '{}\n');
    expect(resolve(marked).write.primary).toBe(path.basename(marked));
    expect(resolve(nested).write.primary).toBe(path.basename(marked));
  });

  it('keeps a real Git repository name under a temporary root', () => {
    const repo = directChild('inventory-');
    execFileSync('git', ['init', '-q', repo], { stdio: 'pipe' });
    expect(resolve(repo).write.primary).toBe(path.basename(repo));
  });

  it('keeps a configured project environment authoritative', () => {
    const context = resolve(root, {
      MEMINDEX_PROJECT_ENVIRONMENTS: JSON.stringify([{ name: 'chosen-project', patterns: [root] }]),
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
    expect(resolve(path.join(physical, 'nested', 'named-folder'), env).write.primary).toBe('named-folder');
  });

  it.each(['/tmp', '/private/tmp'])('includes the system root %s and only its direct children', temporaryRoot => {
    expect(resolve(temporaryRoot).write.primary).toBe('unknown-project');
    expect(resolve(`${temporaryRoot}/tmpabc`).write.primary).toBe('unknown-project');
    expect(resolve(`${temporaryRoot}/child/named-folder`).write.primary).toBe('named-folder');
    expect(resolve(`${temporaryRoot}-outside/plain`).write.primary).toBe('plain');
  });

  it.each(['/var/folders/xx/yy/T', '/private/var/folders/xx/yy/T'])(
    'recognizes the macOS user temp root %s and its direct child', temporaryRoot => {
      expect(resolve(temporaryRoot, {}, 'darwin').write.primary).toBe('unknown-project');
      expect(resolve(`${temporaryRoot}/tmpabc`, {}, 'darwin').write.primary).toBe('unknown-project');
      expect(resolve(`${temporaryRoot}/child/named-folder`, {}, 'darwin').write.primary).toBe('named-folder');
    },
  );

  it.each(['/var/folders', '/private/var/folders'])(
    'does not treat %s or its first levels as temporary roots', prefix => {
      expect(resolve(prefix, {}, 'darwin').write.primary).toBe('folders');
      expect(resolve(`${prefix}/xx`, {}, 'darwin').write.primary).toBe('xx');
      expect(resolve(`${prefix}/xx/yy`, {}, 'darwin').write.primary).toBe('yy');
      expect(resolve(`${prefix}/xx/yy/T-outside/tmpabc`, {}, 'darwin').write.primary).toBe('tmpabc');
    },
  );

  it('compares Windows TEMP and TMP paths without case and respects folder boundaries', () => {
    const env = { TEMP: 'C:\\Users\\Fixture\\Temp', TMP: 'D:\\Scratch' };
    expect(resolve('c:\\users\\FIXTURE\\temp\\session', env, 'win32').write.primary).toBe('unknown-project');
    expect(resolve('d:/SCRATCH', env, 'win32').write.primary).toBe('unknown-project');
    expect(resolve('C:/Users/Fixture/Temp-outside/plain', env, 'win32').write.primary).toBe('plain');
    expect(resolve('c:/users/fixture/TEMP/child/named-folder', env, 'win32').write.primary).toBe('named-folder');
  });
});
