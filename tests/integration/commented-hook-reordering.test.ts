import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildDevinHooks, installDevinHooks, uninstallDevinHooks } from '../../src/services/integrations/DevinHooksInstaller.js';
import { buildGeminiHooks, manageGeminiHooks } from '../../src/services/integrations/GeminiHooksInstaller.js';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const host of ['gemini', 'devin']) test(`${host} keeps a foreign hook comment when replacing an earlier managed hook`, () => {
  const root = mkdtempSync(join(tmpdir(), 'hook-comment-order-'));
  const previous = process.env.CLAUDE_PLUGIN_ROOT;
  try {
    const scripts = join(root, 'plugin/scripts'); mkdirSync(scripts, { recursive: true });
    const worker = join(scripts, 'worker-service.cjs'), runner = join(scripts, 'hook-runner.cjs');
    writeFileSync(worker, ''); writeFileSync(runner, '');
    process.env.CLAUDE_PLUGIN_ROOT = join(root, 'plugin');
    const file = join(root, 'config.json');
    const foreign = '{/* keep audit comment */"hooks":[{"type":"command","command":"audit"}]}';
    const owned = host === 'devin' ? buildDevinHooks('bun', worker, runner).PostToolUse[0]
      : buildGeminiHooks('bun', runner, 'linux').AfterTool[0];
    const event = host === 'devin' ? 'PostToolUse' : 'AfterTool';
    writeFileSync(file, `{"hooks":{"${event}":[${JSON.stringify(owned)},${foreign}]}}`);
    expect(host === 'devin' ? installDevinHooks(file) : manageGeminiHooks('install', file, () => runner)).toBe(0);
    expect(readFileSync(file, 'utf8')).toContain('/* keep audit comment */');
    expect(host === 'devin' ? uninstallDevinHooks(file) : manageGeminiHooks('uninstall', file)).toBe(0);
    expect(readFileSync(file, 'utf8')).toContain('/* keep audit comment */');
    expect(JSON.parse(readFileSync(file, 'utf8').replace('/* keep audit comment */', '')).hooks[event]).toEqual([{ hooks: [{ type: 'command', command: 'audit' }] }]);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_PLUGIN_ROOT; else process.env.CLAUDE_PLUGIN_ROOT = previous;
    removeTree(root, tmpdir());
  }
});
