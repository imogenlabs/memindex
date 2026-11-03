import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { copilotHooksPath } from '../../src/shared/copilot-paths.js';
import {
  buildCopilotHooks, checkCopilotCliHooksStatus, handleCopilotCliCommand, installCopilotCliHooks, uninstallCopilotCliHooks,
} from '../../src/services/integrations/CopilotCliHooksInstaller.js';

const original = { COPILOT_HOME: process.env.COPILOT_HOME, CLAUDE_PLUGIN_ROOT: process.env.CLAUDE_PLUGIN_ROOT, MEMINDEX_DATA_DIR: process.env.MEMINDEX_DATA_DIR };
let scratch: string | undefined;
function setup() {
  scratch = mkdtempSync(path.join(tmpdir(), 'copilot-install-test-'));
  process.env.COPILOT_HOME = path.join(scratch, 'copilot');
  process.env.MEMINDEX_DATA_DIR = path.join(scratch, 'memory');
  const plugin = path.join(scratch, 'plugin');
  mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
  writeFileSync(path.join(plugin, 'scripts', 'worker-service.cjs'), '');
  process.env.CLAUDE_PLUGIN_ROOT = plugin;
}
const read = () => JSON.parse(readFileSync(copilotHooksPath(), 'utf8'));
afterEach(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  if (scratch) removeTree(scratch, tmpdir());
  scratch = undefined;
});

describe('Copilot CLI hooks installation', () => {
  test('writes ~/.copilot/hooks/memindex.json (COPILOT_HOME aware) with every lifecycle event, idempotently', () => {
    setup();
    expect(copilotHooksPath()).toBe(path.join(scratch!, 'copilot', 'hooks', 'memindex.json'));
    expect(installCopilotCliHooks()).toBe(0);
    const first = read();
    expect(first.version).toBe(1);
    for (const [event, command] of Object.entries({
      sessionStart: 'context', userPromptSubmitted: 'session-init', postToolUse: 'observation',
      postToolUseFailure: 'observation', agentStop: 'summarize', sessionEnd: 'session-end',
    })) {
      expect(first.hooks[event]).toHaveLength(1);
      expect(first.hooks[event][0].bash).toContain(`hook copilot-cli ${command}`);
      expect(first.hooks[event][0].powershell).toContain(`'hook' 'copilot-cli' '${command}'`);
      expect(first.hooks[event][0].env).toEqual({ MEMINDEX_DATA_DIR: process.env.MEMINDEX_DATA_DIR });
      expect(first.hooks[event][0].type).toBe('command');
    }
    expect(checkCopilotCliHooksStatus()).toBe(0);
    expect(installCopilotCliHooks()).toBe(0);
    expect(read()).toEqual(first);
  });

  test('quotes paths literally for bash and PowerShell', () => {
    const hooks = buildCopilotHooks("/tmp/bun ' $HOME", "/tmp/w `echo x`/worker-service.cjs");
    expect(hooks.hooks.postToolUse[0].bash).toBe(`'/tmp/bun '"'"' $HOME' '/tmp/w \`echo x\`/worker-service.cjs' hook copilot-cli observation`);
    expect(hooks.hooks.postToolUse[0].powershell).toBe(`& '/tmp/bun '' $HOME' '/tmp/w \`echo x\`/worker-service.cjs' 'hook' 'copilot-cli' 'observation'`);
  });

  test('uninstall removes only our file; status reports it gone; a foreign file is never touched', async () => {
    setup();
    expect(await handleCopilotCliCommand('install', [])).toBe(0);
    expect(await handleCopilotCliCommand('uninstall', [])).toBe(0);
    expect(existsSync(copilotHooksPath())).toBe(false);
    expect(checkCopilotCliHooksStatus()).toBe(1);
    expect(uninstallCopilotCliHooks()).toBe(0);

    const foreign = { version: 1, hooks: { sessionStart: [{ type: 'command', bash: 'echo mine' }] } };
    mkdirSync(path.dirname(copilotHooksPath()), { recursive: true });
    writeFileSync(copilotHooksPath(), JSON.stringify(foreign));
    expect(installCopilotCliHooks()).toBe(1);
    expect(uninstallCopilotCliHooks()).toBe(1);
    expect(read()).toEqual(foreign);
    writeFileSync(copilotHooksPath(), '{not json');
    expect(installCopilotCliHooks()).toBe(1);
    expect(readFileSync(copilotHooksPath(), 'utf8')).toBe('{not json');
    expect(await handleCopilotCliCommand('unsupported', [])).toBe(1);
  });
});
