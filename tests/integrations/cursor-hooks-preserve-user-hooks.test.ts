import { removeTree } from '../../src/shared/safe-remove.js';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

// install/uninstall must treat ~/.cursor/hooks.json as shared with the user:
// only entries running `worker-service ... hook cursor` are memindex's.
describe('Cursor hooks.json install/uninstall preserves user hooks', () => {
  let tmp: string;
  let home: string;
  let hooksJsonPath: string;
  let originalCwd: string;
  const saved: Record<string, string | undefined> = {};

  const userHook = { command: './my-audit.sh' };

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'cursor-hooks-')));
    home = path.join(tmp, 'workspace');
    const pluginRoot = path.join(tmp, 'plugin');
    mkdirSync(path.join(home, '.cursor'), { recursive: true });
    mkdirSync(path.join(pluginRoot, 'scripts'), { recursive: true });
    writeFileSync(path.join(pluginRoot, 'scripts', 'hook-runner.cjs'), '');
    hooksJsonPath = path.join(home, '.cursor', 'hooks.json');
    for (const key of ['CLAUDE_PLUGIN_ROOT']) saved[key] = process.env[key];
    process.env.CLAUDE_PLUGIN_ROOT = pluginRoot;
    // Use the 'project' target (.cursor under cwd): never touches the real ~/.cursor.
    originalCwd = process.cwd();
    process.chdir(home);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    removeTree(tmp, tmpdir());
  });

  async function installer() {
    const mod = await import('../../src/services/integrations/CursorHooksInstaller.js');
    // Safety: the hooks.json under test must live in the temp workspace.
    expect(path.dirname(hooksJsonPath)).toBe(mod.getTargetDir('project')!);
    return mod;
  }

  const read = () => JSON.parse(readFileSync(hooksJsonPath, 'utf-8'));
  const isOurs = (h: { command: string }) => h.command.includes('hook-runner') && h.command.includes('hook cursor');

  it('install wires the postToolUse events that record reads, searches and failures', async () => {
    const { installCursorHooks } = await installer();
    expect(await installCursorHooks('project')).toBe(0);

    const config = read();
    const postToolUse = config.hooks.postToolUse.filter(isOurs);
    expect(postToolUse).toHaveLength(1);
    expect(postToolUse[0].matcher).toBe('Read|Grep|Task');
    expect(postToolUse[0].command).toContain('hook cursor observation');
    const postToolUseFailure = config.hooks.postToolUseFailure.filter(isOurs);
    expect(postToolUseFailure).toHaveLength(1);
    expect(postToolUseFailure[0].matcher).toBe('Read|Grep|Task|Write');
    expect(postToolUseFailure[0].command).toContain('hook cursor observation');
  });

});
