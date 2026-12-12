import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from 'jsonc-parser';
import { installDevinHooks, configureDevinMcp, checkDevinHooksStatus, uninstallDevinHooks } from '../../src/services/integrations/DevinHooksInstaller.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('Devin installs and removes hooks and MCP from commented configs without stripping user comments', () => {
  const root = mkdtempSync(join(tmpdir(), 'devin-comments-'));
  const previous = process.env.CLAUDE_PLUGIN_ROOT;
  try {
    mkdirSync(join(root, 'plugin/scripts'), { recursive: true });
    for (const name of ['worker-service', 'hook-runner', 'mcp-server']) writeFileSync(join(root, `plugin/scripts/${name}.cjs`), '');
    process.env.CLAUDE_PLUGIN_ROOT = join(root, 'plugin');
    const config = join(root, 'config.json'), mcp = join(root, 'mcp_config.json');
    const hookComment = '// keep audit';
    const serverComment = '/* keep peer */';
    writeFileSync(config, '\uFEFF{\n// model\n"agent":{"model":"sonnet"},"hooks":{"PostToolUse":[{'+hookComment+'\n"matcher":"exec","hooks":[{"type":"command","command":"audit"}]}]}}');
    writeFileSync(mcp, '{// servers\n"mcpServers":{"peer":{'+serverComment+'"command":"peer"}}}');
    expect(installDevinHooks(config)).toBe(0);
    expect(configureDevinMcp(mcp)).toBe(0);
    expect(checkDevinHooksStatus(config)).toBe(0);
    expect(installDevinHooks(config)).toBe(0);
    expect(readFileSync(config, 'utf8')).toContain(hookComment);
    expect(readFileSync(mcp, 'utf8')).toContain(serverComment);
    expect(uninstallDevinHooks(config)).toBe(0);
    const after = readFileSync(config, 'utf8'), afterMcp = readFileSync(mcp, 'utf8');
    expect(after).toContain('// model'); expect(after).toContain(hookComment);
    expect(afterMcp).toContain('// servers'); expect(afterMcp).toContain(serverComment);
    expect(parse(after.replace(/^\uFEFF/, '')).hooks.PostToolUse).toEqual([{ matcher: 'exec', hooks: [{ type: 'command', command: 'audit' }] }]);
    expect(parse(afterMcp).mcpServers).toEqual({ peer: { command: 'peer' } });
    writeFileSync(config, '{ // broken\n "hooks": nope }');
    expect(installDevinHooks(config)).toBe(1);
    expect(readFileSync(config, 'utf8')).toBe('{ // broken\n "hooks": nope }');
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_PLUGIN_ROOT; else process.env.CLAUDE_PLUGIN_ROOT = previous;
    removeTree(root, tmpdir());
  }
});
