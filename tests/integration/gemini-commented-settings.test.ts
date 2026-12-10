import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from 'jsonc-parser';
import { manageGeminiHooks } from '../../src/services/integrations/GeminiHooksInstaller.js';
import { migrateInstalledHookCommands } from '../../src/npx-cli/install/migrate-hook-commands.js';
import { mkdirSync } from 'fs';
import { removeTree } from '../../src/shared/safe-remove.js';

test('Gemini manages commented settings and update preserves comments while replacing stale paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-comments-'));
  try {
    const directory = join(root, '.gemini'); mkdirSync(directory);
    const file = join(directory, 'settings.json');
    const old = join(root, '.claude/plugins/cache/memindex/memindex/old/scripts/hook-runner.cjs');
    writeFileSync(file, '{ /* profile */ "theme":"light","hooks":{} }');
    expect(manageGeminiHooks('install', file, () => old)).toBe(0);
    expect(manageGeminiHooks('status', file)).toBe(0);
    const target = join(root, 'current/scripts/hook-runner.cjs');
    mkdirSync(join(root, 'current/scripts'), { recursive: true }); writeFileSync(target, '');
    expect(migrateInstalledHookCommands({ home: root, env: {}, cwd: root, enterpriseDir: null, hookScriptPath: target })).toContain(file);
    expect(readFileSync(file, 'utf8')).toContain('/* profile */');
    expect(readFileSync(file, 'utf8')).not.toContain('/old/');
    expect(manageGeminiHooks('uninstall', file)).toBe(0);
    expect(readFileSync(file, 'utf8')).toContain('/* profile */');
    expect(parse(readFileSync(file, 'utf8'))).toEqual({ theme: 'light', hooks: {} });
    writeFileSync(file, '{ /* malformed */ "hooks": nope }');
    expect(manageGeminiHooks('install', file, () => old)).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe('{ /* malformed */ "hooks": nope }');
  } finally { removeTree(root, tmpdir()); }
});
