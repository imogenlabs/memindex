
import path from 'path';
import { homedir } from 'os';
import { existsSync, readFileSync, mkdirSync, unlinkSync } from 'fs';
import { writeFileAtomic } from '../../shared/atomic-json.js';
import { logger } from '../../utils/logger.js';
import { getMcpServerAbsolutePath, getNodeAbsolutePath } from './install-paths.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { injectContextIntoMarkdownFile } from '../../utils/context-injection.js';
import { copilotHomeDir } from '../../shared/copilot-paths.js';

export const PLACEHOLDER_CONTEXT = `# memindex: Cross-Session Memory

*No context yet. Complete your first session and context will appear here.*

Use memindex's MCP search tools for manual memory queries.`;

export function buildMcpServerEntry(mcpServerPath: string): { command: string; args: string[] } {
  return {
    command: getNodeAbsolutePath(),
    args: [mcpServerPath],
  };
}

export function writeMcpJsonConfig(
  configFilePath: string,
  mcpServerPath: string,
  serversKeyName: string = 'mcpServers',
  entryExtras: Record<string, unknown> = {},
): void {
  const parentDirectory = path.dirname(configFilePath);
  mkdirSync(parentDirectory, { recursive: true });

  const existingConfig = readJsonSafe<Record<string, any>>(configFilePath, {});

  if (!existingConfig[serversKeyName]) {
    existingConfig[serversKeyName] = {};
  }

  existingConfig[serversKeyName]['memindex'] = { ...buildMcpServerEntry(mcpServerPath), ...entryExtras };

  writeFileAtomic(configFilePath, JSON.stringify(existingConfig, null, 2) + '\n');
}

interface McpInstallerConfig {
  ideId: string;
  ideLabel: string;
  configPath: string;
  configKey: 'servers' | 'mcpServers';
  contextPath?: string;
  entryExtras?: Record<string, unknown>;
  afterWrite?: () => void;
}

function installMcpIntegration(config: McpInstallerConfig): () => Promise<number> {
  return async (): Promise<number> => {
    console.log(`\nInstalling MemIndex MCP integration for ${config.ideLabel}...\n`);

    const mcpServerPath = getMcpServerAbsolutePath();
    if (!mcpServerPath) {
      console.error('Could not find MCP server script');
      console.error('   Expected at: ~/.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
      return 1;
    }

    const configPath = config.configPath;

    const skipWarpConfigWrite = config.ideId === 'warp' && !existsSync(path.dirname(configPath));

    const contextPath = config.contextPath;

    try {
      writeMcpConfigAndContext(config, configPath, mcpServerPath, skipWarpConfigWrite, contextPath);
      return 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nInstallation failed: ${message}`);
      return 1;
    }
  };
}

function writeMcpConfigAndContext(
  config: McpInstallerConfig,
  configPath: string,
  mcpServerPath: string,
  skipWarpConfigWrite: boolean,
  contextPath: string | undefined,
): void {
  if (skipWarpConfigWrite) {
    console.log(`  Note: ~/.warp/ not found. MCP may need to be configured via Warp Drive UI.`);
  } else {
    writeMcpJsonConfig(configPath, mcpServerPath, config.configKey, config.entryExtras);
    console.log(`  MCP config written to: ${configPath}`);
  }

  config.afterWrite?.();

  if (contextPath) {
    injectContextIntoMarkdownFile(contextPath, PLACEHOLDER_CONTEXT, undefined, process.cwd());
    console.log(`  Context placeholder written to: ${contextPath}`);
  }

  const summaryLines = [`\nInstallation complete!\n`];
  summaryLines.push(`MCP config:  ${configPath}`);
  if (contextPath) {
    summaryLines.push(`Context:     ${contextPath}`);
  }
  summaryLines.push('');
  summaryLines.push(`Note: This is an MCP-only integration providing search tools and context.`);
  summaryLines.push(`Transcript capture is not available for ${config.ideLabel}.`);
  if (config.ideId === 'warp') {
    summaryLines.push('If MCP config via file is not supported, configure MCP through Warp Drive UI.');
  }
  summaryLines.push('');
  summaryLines.push('Next steps:');
  summaryLines.push('  1. Start memindex worker: npx memindex start');
  summaryLines.push(`  2. Restart ${config.ideLabel} to pick up the MCP server`);
  summaryLines.push('');
  console.log(summaryLines.join('\n'));
}

export function copilotCliMcpConfigPath(): string {
  return path.join(copilotHomeDir(), 'mcp-config.json');
}

// Earlier releases wrote the server here, a file Copilot CLI never reads.
function legacyCopilotCliMcpConfigPath(): string {
  return path.join(homedir(), '.github', 'copilot', 'mcp.json');
}

function removeMemIndexServer(configPath: string, serversKeyName: string, deleteWhenEmpty = false): boolean {
  if (!existsSync(configPath)) return false;
  const config = readJsonSafe<Record<string, any>>(configPath, {});
  if (!config[serversKeyName]?.['memindex']) return false;
  delete config[serversKeyName]['memindex'];
  const onlyEmptyServersLeft = deleteWhenEmpty && Object.keys(config).length === 1 && Object.keys(config[serversKeyName]).length === 0;
  if (onlyEmptyServersLeft) {
    unlinkSync(configPath);
  } else {
    writeFileAtomic(configPath, JSON.stringify(config, null, 2) + '\n');
  }
  return true;
}

function removeLegacyCopilotCliMcpEntry(): void {
  const legacyPath = legacyCopilotCliMcpConfigPath();
  if (removeMemIndexServer(legacyPath, 'servers', true)) {
    console.log(`  Removed the old MemIndex entry from ${legacyPath}`);
  }
}

const COPILOT_CLI_CONFIG: McpInstallerConfig = {
  ideId: 'copilot-cli',
  ideLabel: 'Copilot CLI',
  get configPath() { return copilotCliMcpConfigPath(); },
  configKey: 'mcpServers',
  entryExtras: { type: 'local', tools: ['*'] },
  contextPath: path.join(process.cwd(), '.github', 'copilot-instructions.md'),
  afterWrite: removeLegacyCopilotCliMcpEntry,
};

export function uninstallCopilotCliMcpIntegration(): number {
  const configPath = copilotCliMcpConfigPath();
  const removedCurrent = removeMemIndexServer(configPath, 'mcpServers');
  if (removedCurrent) console.log(`  Removed the MemIndex entry from ${configPath}`);
  removeLegacyCopilotCliMcpEntry();
  return 0;
}

const ROO_CODE_CONFIG: McpInstallerConfig = {
  ideId: 'roo-code',
  ideLabel: 'Roo Code',
  configPath: path.join(process.cwd(), '.roo', 'mcp.json'),
  configKey: 'mcpServers',
  contextPath: path.join(process.cwd(), '.roo', 'rules', 'memindex-context.md'),
};

const WARP_CONFIG: McpInstallerConfig = {
  ideId: 'warp',
  ideLabel: 'Warp',
  configPath: path.join(homedir(), '.warp', '.mcp.json'),
  configKey: 'mcpServers',
  contextPath: path.join(process.cwd(), 'WARP.md'),
};

/** Remove MemIndex from Warp's global MCP servers. */
export function uninstallWarpMcpIntegration(): number {
  const { configPath } = WARP_CONFIG;
  if (!removeMemIndexServer(configPath, 'mcpServers')) return 1;
  console.log(`  Removed MemIndex from the Warp MCP servers in: ${configPath}`);
  return 0;
}

// Goose reads %APPDATA%\Block\goose\config on Windows and ~/.config/goose elsewhere.
export function getGooseConfigPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): string {
  if (platform === 'win32') {
    const appData = env.APPDATA || path.win32.join(home, 'AppData', 'Roaming');
    return path.win32.join(appData, 'Block', 'goose', 'config', 'config.yaml');
  }
  return path.join(home, '.config', 'goose', 'config.yaml');
}

function gooseConfigHasMemIndexEntry(yamlContent: string): boolean {
  return yamlContent.includes('memindex:') &&
    yamlContent.includes('mcpServers:');
}

function buildGooseMemIndexEntryYaml(mcpServerPath: string, withHeader = false): string {
  return [
    ...(withHeader ? ['mcpServers:'] : []),
    '  memindex:',
    `    command: ${JSON.stringify(getNodeAbsolutePath())}`,
    '    args:',
    `      - ${JSON.stringify(mcpServerPath)}`,
  ].join('\n');
}

export async function installGooseMcpIntegration(): Promise<number> {
  console.log('\nInstalling MemIndex MCP integration for Goose...\n');

  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    return 1;
  }

  const configPath = getGooseConfigPath();
  const configDirectory = path.dirname(configPath);

  try {
    mkdirSync(configDirectory, { recursive: true });
    mergeGooseYamlConfig(configPath, mcpServerPath);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }
}

export function mergeGooseYamlConfig(configPath: string, mcpServerPath: string): void {
  if (existsSync(configPath)) {
    let yamlContent = readFileSync(configPath, 'utf-8');

    if (gooseConfigHasMemIndexEntry(yamlContent)) {
      const memIndexPattern = /( {2}memindex:\n(?:.*\n)*?(?= {2}\S|\n\n|^\S|$))/m;
      const newEntry = buildGooseMemIndexEntryYaml(mcpServerPath) + '\n';

      if (!memIndexPattern.test(yamlContent)) {
        throw new Error('Found mcpServers/memindex markers but could not locate a replaceable memindex block');
      }
      yamlContent = yamlContent.replace(memIndexPattern, newEntry);
      writeFileAtomic(configPath, yamlContent);
      console.log(`  Updated existing memindex entry in: ${configPath}`);
    } else if (yamlContent.includes('mcpServers:')) {
      const mcpServersIndex = yamlContent.indexOf('mcpServers:');
      const insertionPoint = mcpServersIndex + 'mcpServers:'.length;
      const newEntry = '\n' + buildGooseMemIndexEntryYaml(mcpServerPath);

      yamlContent =
        yamlContent.slice(0, insertionPoint) +
        newEntry +
        yamlContent.slice(insertionPoint);

      writeFileAtomic(configPath, yamlContent);
      console.log(`  Added memindex to existing mcpServers in: ${configPath}`);
    } else {
      const lines = yamlContent.trimEnd() ? yamlContent.trimEnd().split('\n') : [];
      const documentEnd = lines.findIndex(line => /^\.\.\.(?:\s|$)/.test(line));
      lines.splice(documentEnd === -1 ? lines.length : documentEnd, 0,
        ...buildGooseMemIndexEntryYaml(mcpServerPath, true).split('\n'));
      yamlContent = lines.join('\n') + '\n';
      writeFileAtomic(configPath, yamlContent);
      console.log(`  Appended mcpServers section to: ${configPath}`);
    }
  } else {
    const templateContent = buildGooseMemIndexEntryYaml(mcpServerPath, true) + '\n';
    writeFileAtomic(configPath, templateContent);
    console.log(`  Created config with MCP server: ${configPath}`);
  }

  console.log(`
Installation complete!

MCP config:  ${configPath}

Note: This is an MCP-only integration providing search tools and context.
Transcript capture is not available for Goose.

Next steps:
  1. Start memindex worker: npx memindex start
  2. Restart Goose to pick up the MCP server
`);
}

export const MCP_IDE_INSTALLERS: Record<string, () => Promise<number>> = {
  'copilot-cli': installMcpIntegration(COPILOT_CLI_CONFIG),
  'goose': installGooseMcpIntegration,
  'roo-code': installMcpIntegration(ROO_CODE_CONFIG),
  'warp': installMcpIntegration(WARP_CONFIG),
};

/**
 * Used by `npx memindex update`: rewrites the tool's MemIndex search setting with current paths,
 * but writes no context file into the folder update was started from (that belongs to install).
 */
export const MCP_IDE_REPAIRERS: Record<string, () => Promise<number>> = {
  'copilot-cli': installMcpIntegration({ ...COPILOT_CLI_CONFIG, configPath: copilotCliMcpConfigPath(), contextPath: undefined }),
  'goose': installGooseMcpIntegration,
  'warp': installMcpIntegration({ ...WARP_CONFIG, contextPath: undefined }),
};
