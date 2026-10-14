import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  readAndStripContextTags,
  removeLegacyCodexMcpSearchConfig,
  setTomlFeatureEnabled,
  setTomlPluginEnabled,
} from '../../src/services/integrations/CodexCliInstaller.js';

describe('Codex legacy AGENTS.md context cleanup', () => {
  it('strips only the old block when the user text mentions a closing tag before it', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codex-agents-md-'));
    const consoleLog = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const agentsMdPath = join(directory, 'AGENTS.md');
      writeFileSync(
        agentsMdPath,
        '# My rules\n\nNever edit the </memindex-context> tag by hand.\n\n<memindex-context>\nstale memory\n</memindex-context>\n\n## After\n',
      );

      readAndStripContextTags(agentsMdPath);

      expect(readFileSync(agentsMdPath, 'utf-8'))
        .toBe('# My rules\n\nNever edit the </memindex-context> tag by hand.\n\n## After\n');
    } finally {
      consoleLog.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('Codex CLI installer config repair', () => {
  it('adds memindex plugin enablement when missing', () => {
    const result = setTomlPluginEnabled('model = "gpt-5.5"\n', 'memindex@memindex-local', true);

    expect(result).toContain('[plugins."memindex@memindex-local"]');
    expect(result).toContain('enabled = true');
  });

  it('updates existing plugin enablement in place', () => {
    const input = [
      '[plugins."memindex@memindex"]',
      'enabled = true',
      '',
      '[marketplaces.memindex-local]',
      'source_type = "git"',
      '',
    ].join('\n');

    const result = setTomlPluginEnabled(input, 'memindex@memindex', false);

    expect(result).toContain('[plugins."memindex@memindex"]\nenabled = false');
    expect(result).toContain('[marketplaces.memindex-local]');
  });

  it('inserts enabled into an existing plugin section without touching the next section', () => {
    const input = [
      '[plugins."memindex@memindex-local"]',
      '',
      '[hooks.state]',
      '',
    ].join('\n');

    const result = setTomlPluginEnabled(input, 'memindex@memindex-local', true);

    expect(result).toContain('[plugins."memindex@memindex-local"]\nenabled = true\n');
    expect(result).toContain('[hooks.state]');
  });

  it('enables the current Codex hooks feature flag', () => {
    const input = [
      '[features]',
      'shell_snapshot = true',
      '',
      '[plugins."memindex@memindex-local"]',
      'enabled = true',
      '',
    ].join('\n');

    const result = setTomlFeatureEnabled(input, 'hooks', true);

    expect(result).toContain('[features]\nhooks = true\nshell_snapshot = true');
    expect(result).toContain('[plugins."memindex@memindex-local"]');
    expect(result).not.toContain('codex_hooks');
  });

  it('removes stale legacy memindex mcp-search config', () => {
    const input = [
      'model = "gpt-5.5"',
      '',
      '[mcp_servers.playwright]',
      'command = "npx"',
      '',
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/Users/alexnewman/.codex/plugins/cache/memindex-local/memindex/12.7.5/scripts/mcp-server.cjs"]',
      '',
      '[plugins."memindex@memindex-local"]',
      'enabled = true',
      '',
    ].join('\n');

    const result = removeLegacyCodexMcpSearchConfig(input);

    expect(result).toContain('[mcp_servers.playwright]');
    expect(result).toContain('[plugins."memindex@memindex-local"]');
    expect(result).not.toContain('[mcp_servers.mcp-search]');
    expect(result).not.toContain('12.7.5/scripts/mcp-server.cjs');
  });

  it('also removes a stale mcp-search entry that still points into an agent-mem install', () => {
    const input = [
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/home/u/.codex/plugins/cache/agent-mem-local/agent-mem/13.0.0/scripts/mcp-server.cjs"]',
      '',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');

    const result = removeLegacyCodexMcpSearchConfig(input);

    expect(result).not.toContain('mcp-search');
    expect(result).toContain('[features]\nhooks = true');
  });

  it('removes child tables for the stale legacy mcp-search config', () => {
    const input = [
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/tmp/memindex/scripts/mcp-server.cjs"]',
      '',
      '[mcp_servers.mcp-search.tools.search]',
      'approval_mode = "approve"',
      '',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');

    const result = removeLegacyCodexMcpSearchConfig(input);

    expect(result).not.toContain('mcp-search');
    expect(result).toContain('[features]\nhooks = true');
  });

  it('does not add a leading newline when the stale config starts the file', () => {
    const input = [
      '[mcp_servers.mcp-search]',
      'command = "node"',
      'args = ["/tmp/memindex/scripts/mcp-server.cjs"]',
      '',
      '[features]',
      'hooks = true',
      '',
    ].join('\n');

    const result = removeLegacyCodexMcpSearchConfig(input);

    expect(result.startsWith('\n')).toBe(false);
    expect(result).toStartWith('[features]');
  });

  it('preserves non-memindex mcp-search config', () => {
    const input = [
      '[mcp_servers.mcp-search]',
      'command = "python"',
      'args = ["server.py"]',
      '',
    ].join('\n');

    expect(removeLegacyCodexMcpSearchConfig(input)).toBe(input);
  });
});
