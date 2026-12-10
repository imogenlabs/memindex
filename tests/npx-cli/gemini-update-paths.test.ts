import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'shell-quote';
import { migrateInstalledHookCommands } from '../../src/npx-cli/install/migrate-hook-commands.js';
import { buildGeminiHooks } from '../../src/services/integrations/GeminiHooksInstaller.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('update moves Gemini hooks off an absent cache runner and respects Gemini home', () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-update-'));
  try {
    const home = join(root, 'home');
    const geminiHome = join(root, 'gemini-home');
    const target = join(root, 'current', 'scripts', 'hook-runner.cjs');
    mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, '');
    const old = join(home, '.claude/plugins/cache/memindex/memindex/old/scripts/hook-runner.cjs');
    expect(existsSync(old)).toBe(false);
    const file = join(geminiHome, '.gemini/settings.json');
    mkdirSync(dirname(file), { recursive: true });
    const hooks = buildGeminiHooks('bun', old, 'linux');
    const foreign = { type: 'command', name: 'other', command: 'echo hello' };
    hooks.AfterTool[0].hooks!.push(foreign);
    writeFileSync(file, JSON.stringify({ theme: 'light', hooks }));
    const options = { home, hookScriptPath: target, env: { GEMINI_CLI_HOME: geminiHome }, enterpriseDir: null, cwd: root };
    expect(migrateInstalledHookCommands(options)).toContain(file);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    expect(after.theme).toBe('light');
    for (const rules of Object.values(after.hooks) as any[]) expect(parse(rules[0].hooks[0].command)[1]).toBe(target);
    expect(after.hooks.AfterTool[0].hooks[1]).toEqual(foreign);
    expect(migrateInstalledHookCommands(options)).toEqual([]);
  } finally { removeTree(root, tmpdir()); }
});
