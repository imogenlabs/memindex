import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'shell-quote';
import { removeTree } from '../../src/shared/safe-remove.js';
import { migrateInstalledHookCommands } from '../../src/npx-cli/install/migrate-hook-commands.js';

let root: string;
let home: string;
let target: string;
let oldPlugin: string;
let files: string[];
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const write = (file: string, value: unknown) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)); };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hook-command-migration-'));
  home = join(root, 'home');
  oldPlugin = join(home, '.claude', 'plugins', 'cache', 'memindex', 'memindex', '1.5.0');
  target = join(home, '.claude', 'plugins', 'marketplaces', 'memindex', 'plugin', 'scripts', 'hook-runner.cjs');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, 'throw new Error("Never execute fixture hook commands");');
  writeFileSync(join(dirname(target), 'worker-service.cjs'), 'throw new Error("Never execute fixture worker commands");');
  const released = JSON.parse(readFileSync(new URL('../fixtures/hooks/installed-1.5.0.json', import.meta.url), 'utf8'));
  expect(released.release).toBe('1.5.0');
  files = Object.keys(released.files);
  for (const [name, value] of Object.entries(released.files)) {
    const file = join(home, name);
    const contents = (typeof value === 'string' ? value : JSON.stringify(value, null, 2))
      .replaceAll('__OLD_PLUGIN__', oldPlugin).replaceAll('__DATA_DIR__', join(root, 'data')).replaceAll('__RUNTIME__', process.execPath);
    mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, contents);
  }
});
afterEach(() => removeTree(root, tmpdir()));
const run = () => migrateInstalledHookCommands({ home, hookScriptPath: target, env: {}, cwd: join(root, 'workspace'), enterpriseDir: join(root, 'enterprise') });

describe('existing integration hook migration during update and repair', () => {
  test('migrates actual 1.5.0 installer files from an absent old cache, without setup or duplicates', () => {
    expect(existsSync(oldPlugin)).toBe(false);
    const before = Object.fromEntries(files.map(file => [file, readFileSync(join(home, file), 'utf8')]));
    expect(run()).toHaveLength(8);
    for (const file of files.filter(file => !file.includes('.memindex-install.json'))) {
      const after = readFileSync(join(home, file), 'utf8');
      expect(after).toContain('hook-runner.cjs');
      if (file.endsWith('.toml')) {
        const entries = (Bun.TOML.parse(after) as any).hooks;
        expect(entries).toHaveLength(7);
        expect(parse(entries[0].command)).toEqual(['bun', join(dirname(target), 'worker-service.cjs'), 'start']);
        for (const entry of entries.slice(1)) expect(parse(entry.command)[1]).toBe(target);
      } else {
        const previous = JSON.parse(before[file]);
        const current = JSON.parse(after);
        const count = (value: unknown): number => Array.isArray(value) ? value.reduce((sum, child) => sum + count(child), 0)
          : value && typeof value === 'object' ? Object.entries(value).reduce((sum, [key, child]) => sum + (['command', 'bash', 'powershell'].includes(key) && typeof child === 'string' && child.includes(' hook ') ? 1 : count(child)), 0) : 0;
        expect(count(current.hooks ?? current)).toBe(count(previous.hooks ?? previous));
      }
    }
    const after = Object.fromEntries(files.map(file => [file, readFileSync(join(home, file), 'utf8')]));
    expect(run()).toEqual([]);
    for (const file of files) expect(readFileSync(join(home, file), 'utf8')).toBe(after[file]);
    const settings = read(join(home, '.config/muse/settings.json'));
    const receipt = read(join(home, '.config/muse/.memindex-install.json'));
    for (const [event, groups] of Object.entries(settings.hooks) as Array<[string, any[]]>) {
      expect(receipt.hooks[event]).toContainEqual(groups[0].hooks[0]);
      expect(receipt.hooks[event]).toHaveLength(2);
    }
  });

  test('preserves foreign commands, metadata, startup choices, skills, and damaged files', () => {
    const cursor = join(home, '.cursor/hooks.json');
    const config = read(cursor);
    const foreign = { command: `bun "${join(root, 'foreign/scripts/worker-service.cjs')}" hook cursor observation` };
    config.hooks.stop.push(foreign, { command: `echo "${oldPlugin}/scripts/worker-service.cjs hook cursor summarize"` });
    config.unrelated = { skills: false, enabled: false };
    write(cursor, config);
    const broken = join(home, '.grok/hooks/memindex.json');
    writeFileSync(broken, '{broken');
    const kimi = join(home, '.kimi-code/config.toml');
    writeFileSync(kimi, readFileSync(kimi, 'utf8') + '\n# preserve unrelated settings\nskills = false\n');
    run();
    const migrated = read(cursor);
    expect(migrated.unrelated).toEqual(config.unrelated);
    expect(migrated.hooks.stop.slice(1)).toEqual(config.hooks.stop.slice(1));
    expect(readFileSync(broken, 'utf8')).toBe('{broken');
    expect(readFileSync(kimi, 'utf8')).toEndWith('# preserve unrelated settings\nskills = false\n');
  });

  test('a Kimi command line full of backslashes with no closing quote does not stop the repair of the others', () => {
    const kimi = join(home, '.kimi-code/config.toml');
    const begin = '# >>> memindex kimi hooks (managed by memindex; do not edit) >>>\n';
    const stuck = `command = "${'\\a'.repeat(28)}\n`;
    expect(readFileSync(kimi, 'utf8')).toContain(begin);
    writeFileSync(kimi, readFileSync(kimi, 'utf8').replace(begin, () => begin + stuck));
    run();
    const after = readFileSync(kimi, 'utf8');
    expect(after).toContain(stuck);
    expect(after).toContain(target);
    expect(after).not.toContain(oldPlugin);
  });

  test('does not adopt Muse hooks absent their exact ownership receipt', () => {
    const file = join(home, '.config/muse/settings.json');
    const settings = read(file);
    settings.hooks.Stop[0].hooks[0].command += ' --foreign';
    const before = JSON.stringify(settings);
    writeFileSync(file, before);
    run();
    expect(read(file).hooks.Stop).toEqual(settings.hooks.Stop);
  });

  test('migrates released Copilot PowerShell quoting with Windows separators and apostrophes', () => {
    const file = join(home, '.copilot/hooks/memindex.json');
    const config = read(file);
    const windowsScript = join(oldPlugin, "user's cache", 'scripts/worker-service.cjs').replaceAll('/', '\\');
    for (const entries of Object.values(config.hooks) as any[][]) for (const entry of entries) {
      entry.powershell = entry.powershell.replace("'bun'", "'C:\\Program Files\\Bun\\bun.exe'")
        .replace(`'${oldPlugin}/scripts/worker-service.cjs'`, `'${windowsScript.replaceAll("'", "''")}'`);
    }
    write(file, config);
    const spacedTarget = join(root, "new bundle's files", 'scripts/hook-runner.cjs');
    mkdirSync(dirname(spacedTarget), { recursive: true }); writeFileSync(spacedTarget, '');
    writeFileSync(join(dirname(spacedTarget), 'worker-service.cjs'), '');
    migrateInstalledHookCommands({ home, hookScriptPath: spacedTarget, env: {}, cwd: join(root, 'workspace'), enterpriseDir: null });
    for (const entries of Object.values(read(file).hooks) as any[][]) for (const entry of entries) {
      expect(entry.powershell).toContain(`'${spacedTarget.replaceAll("'", "''")}' 'hook' 'copilot-cli'`);
      expect(entry.powershell).not.toContain('worker-service.cjs');
      expect(parse(entry.bash)[1]).toBe(spacedTarget);
    }
    const kimi = Bun.TOML.parse(readFileSync(join(home, '.kimi-code/config.toml'), 'utf8')) as any;
    for (const entry of kimi.hooks.slice(1)) expect(parse(entry.command)[1]).toBe(spacedTarget);
  });

  test('migrates existing Cursor project and enterprise hook files without adding entries', () => {
    const released = read(join(home, '.cursor/hooks.json'));
    const paths = [join(root, 'workspace/.cursor/hooks.json'), join(root, 'enterprise/hooks.json')];
    for (const file of paths) write(file, released);
    const changed = run();
    for (const file of paths) {
      expect(changed).toContain(file);
      const current = read(file);
      expect(Object.keys(current.hooks)).toEqual(Object.keys(released.hooks));
      expect(JSON.stringify(current)).not.toContain('worker-service.cjs');
      expect(JSON.stringify(current)).toContain(target);
    }
    expect(run()).toEqual([]);
  });

  test('migrates Antigravity owned 8.3 paths to an unquoted current 8.3 path', () => {
    const file = join(home, '.gemini/config/hooks.json');
    const command = 'C:/Users/USER~1/.bun/bin/bun.exe C:/Users/USER~1/.claude/plugins/cache/memindex/memindex/1.5.0/scripts/worker-service.cjs hook antigravity-cli observation';
    write(file, { memindex: { PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: 120 }] }] }, other: { Stop: [{ type: 'command', command }] } });
    const spacedTarget = join(root, 'current bundle', 'scripts/hook-runner.cjs');
    mkdirSync(dirname(spacedTarget), { recursive: true }); writeFileSync(spacedTarget, '');
    writeFileSync(join(dirname(spacedTarget), 'worker-service.cjs'), '');
    const options = { home, hookScriptPath: spacedTarget, env: {}, cwd: join(root, 'workspace'), enterpriseDir: null,
      antigravitySpaceFreePath: () => 'C:\\Users\\USER~1\\CURRENT~1\\scripts\\hook-runner.cjs' };
    expect(migrateInstalledHookCommands(options)).toContain(file);
    const after = read(file);
    expect(after.memindex.PostToolUse[0].hooks[0].command).toBe('C:/Users/USER~1/.bun/bin/bun.exe C:/Users/USER~1/CURRENT~1/scripts/hook-runner.cjs hook antigravity-cli observation');
    expect(after.other.Stop[0].command).toBe(command);
    expect(migrateInstalledHookCommands(options)).toEqual([]);
  });
});

describe('a hooks file this user may not change', () => {
  test('is skipped with a warning while every writable file is still migrated', () => {
    if (process.getuid?.() === 0) return; // root can write anywhere; the case cannot arise
    const userCursor = join(home, '.cursor', 'hooks.json');
    const enterpriseDir = join(root, 'enterprise');
    const enterpriseFile = join(enterpriseDir, 'hooks.json');
    write(enterpriseFile, read(userCursor));
    const before = readFileSync(enterpriseFile, 'utf8');
    chmodSync(enterpriseDir, 0o555);
    chmodSync(enterpriseFile, 0o444);
    try {
      const changed = run();
      expect(changed).toContain(userCursor);
      expect(changed).not.toContain(enterpriseFile);
      expect(readFileSync(userCursor, 'utf8')).toContain('hook-runner.cjs');
      expect(readFileSync(enterpriseFile, 'utf8')).toBe(before);
    } finally {
      chmodSync(enterpriseDir, 0o755);
      chmodSync(enterpriseFile, 0o644);
    }
  });
});
