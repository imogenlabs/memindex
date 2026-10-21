import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import { logger } from '../../src/utils/logger.js';
import * as realInstallPathsModule from '../../src/services/integrations/install-paths.js';

const realInstallPathsSnapshot = { ...realInstallPathsModule };

mock.module('../../src/services/integrations/install-paths.js', () => ({
  ...realInstallPathsSnapshot,
  getMcpServerAbsolutePath: () => null,
  getNodeAbsolutePath: () => process.execPath,
}));

describe('OpenCode installer missing-MCP-script warning', () => {
  let tempDir: string;
  let previousConfigDir: string | undefined;
  let warnSpy: ReturnType<typeof spyOn>;
  let consoleWarnSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    tempDir = join(tmpdir(), `opencode-installer-missing-script-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(tempDir, { recursive: true });
    previousConfigDir = process.env.OPENCODE_CONFIG_DIR;
    process.env.OPENCODE_CONFIG_DIR = tempDir;
    warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
    consoleWarnSpy = spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    consoleWarnSpy.mockRestore();
    if (previousConfigDir === undefined) {
      delete process.env.OPENCODE_CONFIG_DIR;
    } else {
      process.env.OPENCODE_CONFIG_DIR = previousConfigDir;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  afterAll(() => {
    mock.module('../../src/services/integrations/install-paths.js', () => realInstallPathsSnapshot);
  });

  function expectUserVisibleWarning(): void {
    expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
    expect(String(consoleWarnSpy.mock.calls[0]?.[0])).toContain('MCP server script not found');

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [component, message] = warnSpy.mock.calls[0] as unknown[];
    expect(component).toBe('OPENCODE');
    expect(String(message)).toContain('MCP server script not found');
  }

  it('warns and reports partial install when the MCP script is missing even if an unrelated MCP server exists', async () => {
    const { registerOpenCodePluginInConfig, OPENCODE_MCP_REGISTRATION_INCOMPLETE } = await import(
      '../../src/services/integrations/OpenCodeInstaller.js'
    );

    writeFileSync(join(tempDir, 'opencode.json'), JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      plugin: ['context-mode'],
      mcp: { context7: { enabled: true } },
    }), 'utf-8');

    const result = registerOpenCodePluginInConfig();

    expect(result).toBe(OPENCODE_MCP_REGISTRATION_INCOMPLETE);

    const configPath = join(tempDir, 'opencode.json');
    const config = JSON.parse(readFileSync(configPath, 'utf-8'));

    expect(config.plugin).toEqual(['context-mode', './plugins/memindex.js']);
    expect(config.mcp).toEqual({ context7: { enabled: true } });
    expect('memindex' in config.mcp).toBe(false);

    expectUserVisibleWarning();
  });

  it('warns when a stale memindex entry is retained because its script no longer exists', async () => {
    const { registerOpenCodePluginInConfig, OPENCODE_MCP_REGISTRATION_INCOMPLETE } = await import(
      '../../src/services/integrations/OpenCodeInstaller.js'
    );

    writeFileSync(join(tempDir, 'opencode.json'), JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      plugin: ['./plugins/memindex.js'],
      mcp: {
        'memindex': {
          type: 'local',
          command: [process.execPath, join(tempDir, 'removed-build', 'mcp-server.cjs')],
        },
      },
    }), 'utf-8');

    const result = registerOpenCodePluginInConfig();

    expect(result).toBe(OPENCODE_MCP_REGISTRATION_INCOMPLETE);

    const config = JSON.parse(readFileSync(join(tempDir, 'opencode.json'), 'utf-8'));
    expect(config.mcp['memindex']).toEqual({
      type: 'local',
      command: [process.execPath, join(tempDir, 'removed-build', 'mcp-server.cjs')],
    });

    expectUserVisibleWarning();
  });

  it('warns conservatively when resolution fails even if a retained entry names an existing file', async () => {
    const { registerOpenCodePluginInConfig, OPENCODE_MCP_REGISTRATION_INCOMPLETE } = await import(
      '../../src/services/integrations/OpenCodeInstaller.js'
    );

    const unrelatedScript = join(tempDir, 'unrelated.js');
    writeFileSync(unrelatedScript, 'console.log("not memindex");\n', 'utf-8');

    writeFileSync(join(tempDir, 'opencode.json'), JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      plugin: ['./plugins/memindex.js'],
      mcp: {
        'memindex': {
          type: 'local',
          command: [process.execPath, unrelatedScript],
        },
      },
    }), 'utf-8');

    const result = registerOpenCodePluginInConfig();

    expect(result).toBe(OPENCODE_MCP_REGISTRATION_INCOMPLETE);
    expectUserVisibleWarning();
  });
});
