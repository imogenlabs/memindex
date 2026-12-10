import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'shell-quote';
import { migrateInstalledHookCommands } from '../../src/npx-cli/install/migrate-hook-commands.js';
import { buildDevinHooks, isMemIndexDevinCommand } from '../../src/services/integrations/DevinHooksInstaller.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('update migrates every marked Devin hook including worker startup without claiming foreign hooks', () => {
  const root = mkdtempSync(join(tmpdir(), 'devin-update-'));
  try {
    const home = join(root, 'home');
    const target = join(root, 'current/scripts/hook-runner.cjs');
    const worker = join(dirname(target), 'worker-service.cjs');
    mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, ''); writeFileSync(worker, '');
    const old = join(home, '.claude/plugins/cache/memindex/memindex/old/scripts');
    expect(existsSync(old)).toBe(false);
    const appData = join(root, 'appdata');
    const file = process.platform === 'win32' ? join(appData, 'devin/config.json') : join(home, '.config/devin/config.json');
    mkdirSync(dirname(file), { recursive: true });
    const hooks = buildDevinHooks('bun', join(old, 'worker-service.cjs'), join(old, 'hook-runner.cjs'));
    const foreign = { type: 'command', command: `"bun" "${join(old, 'worker-service.cjs')}" start` };
    hooks.SessionStart.push({ hooks: [foreign] });
    writeFileSync(file, JSON.stringify({ agent: { model: 'test' }, hooks }));
    const options = { home, hookScriptPath: target, env: { APPDATA: appData }, enterpriseDir: null, cwd: root };
    expect(migrateInstalledHookCommands(options)).toContain(file);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    expect(after.agent).toEqual({ model: 'test' });
    const commands = Object.values(after.hooks).flatMap((rules: any) => rules.flatMap((r: any) => r.hooks));
    expect(commands.filter(isMemIndexDevinCommand)).toHaveLength(7);
    for (const hook of commands.filter(isMemIndexDevinCommand)) {
      const args = parse(hook.command);
      expect(args[1]).toBe(args[2] === 'start' ? worker : target);
      expect(args.at(-1)).toBe('--memindex-devin-hook');
    }
    expect(after.hooks.SessionStart.at(-1).hooks[0]).toEqual(foreign);
    expect(migrateInstalledHookCommands(options)).toEqual([]);
  } finally { removeTree(root, tmpdir()); }
});
