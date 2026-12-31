
import path from 'path';
import { homedir } from 'os';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { existsSync, readFileSync, mkdirSync, unlinkSync } from 'fs';
import { parseJsonWithBom, writeFileAtomic } from '../../shared/atomic-json.js';
import { buildSpawnSyncInvocation, lookupWindowsCommand } from '../../shared/spawn.js';
import { logger } from '../../utils/logger.js';
import { CONTEXT_TAG_OPEN, findContextBlockRange } from '../../utils/context-injection.js';
import { getMcpServerAbsolutePath, getNodeAbsolutePath, stableRuntimeFor } from './install-paths.js';
import { applyEdits, modify } from 'jsonc-parser/lib/esm/main.js';
import { isMemIndexScript, isStaleScript, normalize, parseSettingsJson } from '../../npx-cli/install/repair-settings-text.js';

const OPENCODE_PLUGIN_CONFIG_PATH = './plugins/memindex.js';
const OPENCODE_MCP_SERVER_KEY = 'memindex';

export const OPENCODE_MCP_REGISTRATION_INCOMPLETE = 2;

export const OPENCODE_OLD_CONTEXT_BLOCK_LEFT = 3;

type OpenCodeConfig = {
  $schema?: string;
  plugin?: unknown;
  plugins?: unknown;
  [key: string]: unknown;
};

export type OpenCodePluginApi = 1 | 2;

type OpenCodeVersion = [major: number, minor: number, patch: number];

const OPENCODE_MIN_SUPPORTED_VERSION: OpenCodeVersion = [1, 3, 4];

export function parseOpenCodeVersion(output: string): OpenCodeVersion | null {
  const match = output.match(/^\s*(?:opencode2?\s+)?v?(\d+)\.(\d+)\.(\d+)/im);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compareOpenCodeVersions(left: OpenCodeVersion, right: OpenCodeVersion): number {
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function detectOpenCodeVersion(): OpenCodeVersion | null {
  let newest: OpenCodeVersion | null = null;
  for (const name of ['opencode', 'opencode2']) {
    const command = process.platform === 'win32' ? lookupWindowsCommand(name) : name;
    if (!command) continue;
    const invocation = buildSpawnSyncInvocation(command, ['--version'], {
      env: { ...process.env },
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
    });
    const result = spawnSync(invocation.command, invocation.args, invocation.options);
    if (result.status !== 0 || typeof result.stdout !== 'string') continue;
    const version = parseOpenCodeVersion(result.stdout);
    if (version && (!newest || compareOpenCodeVersions(version, newest) > 0)) newest = version;
  }
  return newest;
}

function openCodePluginApiFor(version: OpenCodeVersion | null): OpenCodePluginApi {
  return version && version[0] >= 2 ? 2 : 1;
}

export function getOpenCodeConfigDirectory(): string {
  if (process.env.OPENCODE_CONFIG_DIR) {
    return process.env.OPENCODE_CONFIG_DIR;
  }
  return path.join(homedir(), '.config', 'opencode');
}

export function getOpenCodePluginsDirectory(): string {
  return path.join(getOpenCodeConfigDirectory(), 'plugins');
}

export function getOpenCodeConfigPath(): string {
  return path.join(getOpenCodeConfigDirectory(), 'opencode.json');
}

export function getOpenCodeAgentsMdPath(): string {
  return path.join(getOpenCodeConfigDirectory(), 'AGENTS.md');
}

export function getInstalledPluginPath(): string {
  return path.join(getOpenCodePluginsDirectory(), 'memindex.js');
}

function getOpenCodePluginEntries(config: OpenCodeConfig, key: 'plugin' | 'plugins' = 'plugin'): unknown[] {
  if (Array.isArray(config[key])) {
    return config[key] as unknown[];
  }
  return config[key] === undefined ? [] : [config[key]];
}

export function addOpenCodePluginReference(config: OpenCodeConfig): OpenCodeConfig {
  const existingPlugins = getOpenCodePluginEntries(config);
  if (existingPlugins.includes(OPENCODE_PLUGIN_CONFIG_PATH)) {
    return config;
  }

  return {
    ...config,
    plugin: [...existingPlugins, OPENCODE_PLUGIN_CONFIG_PATH],
  };
}

export function removeOpenCodePluginReference(config: OpenCodeConfig): OpenCodeConfig {
  const next: OpenCodeConfig = { ...config };
  for (const key of ['plugin', 'plugins'] as const) {
    if (config[key] === undefined) continue;
    next[key] = getOpenCodePluginEntries(config, key).filter(
      (plugin) => plugin !== OPENCODE_PLUGIN_CONFIG_PATH,
    );
  }
  return next;
}

function getOpenCodeMcpEntry(config: OpenCodeConfig): Record<string, unknown> {
  return (config.mcp && typeof config.mcp === 'object')
    ? config.mcp as Record<string, unknown>
    : {};
}

export function addOpenCodeMcpReference(config: OpenCodeConfig): OpenCodeConfig {
  return addOpenCodeMcpReferenceWithStatus(config).config;
}

function addOpenCodeMcpReferenceWithStatus(
  config: OpenCodeConfig,
): { config: OpenCodeConfig; mcpServerResolved: boolean } {
  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) return { config, mcpServerResolved: false };

  const command = [getNodeAbsolutePath(), mcpServerPath];
  const existingMcp = getOpenCodeMcpEntry(config);
  const current = existingMcp[OPENCODE_MCP_SERVER_KEY];
  if (
    current
    && typeof current === 'object'
    && (current as { type?: unknown }).type === 'local'
    && Array.isArray((current as { command?: unknown }).command)
    && JSON.stringify((current as { command: unknown[] }).command) === JSON.stringify(command)
  ) {
    return { config, mcpServerResolved: true };
  }

  return {
    config: {
      ...config,
      mcp: {
        ...existingMcp,
        [OPENCODE_MCP_SERVER_KEY]: { type: 'local', command },
      },
    },
    mcpServerResolved: true,
  };
}

export function removeOpenCodeMcpReference(config: OpenCodeConfig): OpenCodeConfig {
  const existingMcp = getOpenCodeMcpEntry(config);
  if (!(OPENCODE_MCP_SERVER_KEY in existingMcp)) {
    return config;
  }

  const { [OPENCODE_MCP_SERVER_KEY]: _removed, ...remainingMcp } = existingMcp;
  const next: OpenCodeConfig = { ...config, mcp: remainingMcp };
  if (Object.keys(remainingMcp).length === 0) {
    delete next.mcp;
  }
  return next;
}

/**
 * On update, rewrite an existing MemIndex search entry with the current paths, so it never points at
 * a deleted version folder. A config without the entry is left as it is: update does not add one.
 */
function refreshOpenCodeMcpEntry(): void {
  const configPath = getOpenCodeConfigPath();
  if (!existsSync(configPath)) return;
  try {
    const raw = readFileSync(configPath, 'utf-8');
    const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
    const body = raw.slice(bom.length);
    const parsed = parseSettingsJson(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const entry = (getOpenCodeMcpEntry(parsed as OpenCodeConfig))[OPENCODE_MCP_SERVER_KEY] as { type?: unknown; command?: unknown } | undefined;
    const command = entry?.type === 'local' && Array.isArray(entry.command) ? entry.command : null;
    const currentServer = getMcpServerAbsolutePath();
    // Only an out-of-date MemIndex script, and a Homebrew version-folder runtime, change; every
    // other item, field and the file's layout stay as the user left them.
    if (!command || !command.some(isMemIndexScript) || !currentServer) return;
    const normalizedCurrent = normalize(currentServer);
    const edits: [number, string][] = [];
    command.forEach((item, index) => {
      if (isMemIndexScript(item) && normalize(item) !== normalizedCurrent && isStaleScript(item, existsSync)) edits.push([index, currentServer]);
      else if (index === 0) { const runtime = stableRuntimeFor(item); if (runtime) edits.push([index, runtime]); }
    });
    if (edits.length === 0) return;
    const format = { formattingOptions: { insertSpaces: !/^\t/m.test(body), tabSize: (body.match(/^( +)"/m)?.[1].length ?? 2), eol: body.includes('\r\n') ? '\r\n' : '\n' } };
    let next = body;
    for (const [index, value] of edits) next = applyEdits(next, modify(next, ['mcp', OPENCODE_MCP_SERVER_KEY, 'command', index], value, format));
    writeFileAtomic(configPath, bom + next);
    console.log(`  MemIndex search setting refreshed in: ${configPath}`);
  } catch (error) {
    console.warn(`  Could not refresh the MemIndex search setting in ${configPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function registerOpenCodePluginInConfig(api: OpenCodePluginApi = 1): number {
  const configPath = getOpenCodeConfigPath();
  const defaultConfig: OpenCodeConfig = {
    $schema: 'https://opencode.ai/config.json',
  };

  try {
    const config = existsSync(configPath)
      ? parseJsonWithBom<OpenCodeConfig>(readFileSync(configPath, 'utf-8'))
      : defaultConfig;
    const withPlugin = api === 2
      ? removeOpenCodePluginReference(config)
      : addOpenCodePluginReference(config);
    const { config: updatedConfig, mcpServerResolved } = addOpenCodeMcpReferenceWithStatus(withPlugin);

    writeFileAtomic(configPath, `${JSON.stringify(updatedConfig, null, 2)}\n`);

    if (!mcpServerResolved) {
      const message = 'MCP server script not found — memindex MCP server could not be registered';
      logger.warn('OPENCODE', message, { path: configPath });
      console.warn(`  ${message}: ${configPath}`);
      return OPENCODE_MCP_REGISTRATION_INCOMPLETE;
    }

    console.log(`  Plugin registered in: ${configPath}`);
    logger.info('OPENCODE', 'Plugin registered in config', { path: configPath });

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to register OpenCode plugin in config: ${message}`);
    return 1;
  }
}

export function deregisterOpenCodePluginFromConfig(): number {
  const configPath = getOpenCodeConfigPath();
  if (!existsSync(configPath)) {
    return 0;
  }

  try {
    const config = parseJsonWithBom<OpenCodeConfig>(readFileSync(configPath, 'utf-8'));
    const updatedConfig = removeOpenCodeMcpReference(removeOpenCodePluginReference(config));

    writeFileAtomic(configPath, `${JSON.stringify(updatedConfig, null, 2)}\n`);
    console.log(`  Plugin deregistered from: ${configPath}`);
    logger.info('OPENCODE', 'Plugin deregistered from config', { path: configPath });

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to deregister OpenCode plugin from config: ${message}`);
    return 1;
  }
}

export function findBuiltPluginPath(): string | null {
  const possiblePaths = [
    path.join(
      process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude'),
      'plugins', 'marketplaces', 'memindex',
      'dist', 'opencode-plugin', 'index.js',
    ),
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'dist', 'opencode-plugin', 'index.js'),
  ];

  for (const candidatePath of possiblePaths) {
    if (existsSync(candidatePath)) {
      return candidatePath;
    }
  }

  return null;
}

export function installOpenCodePlugin(version: OpenCodeVersion | null = detectOpenCodeVersion(), options: { refreshOnly?: boolean } = {}): number {
  if (version && compareOpenCodeVersions(version, OPENCODE_MIN_SUPPORTED_VERSION) < 0) {
    console.warn(
      `  OpenCode ${version.join('.')} cannot load the memindex plugin; it needs OpenCode ${OPENCODE_MIN_SUPPORTED_VERSION.join('.')} or later. Update OpenCode, then restart it.`,
    );
  }

  if (options.refreshOnly && !existsSync(getInstalledPluginPath())) {
    refreshOpenCodeMcpEntry();
    return 0;
  }
  const builtPluginPath = findBuiltPluginPath();
  if (!builtPluginPath) {
    console.error('Could not find built OpenCode plugin bundle.');
    console.error('  Expected at: dist/opencode-plugin/index.js');
    console.error('  Run the build first: npm run build');
    return 1;
  }

  const pluginsDirectory = getOpenCodePluginsDirectory();
  const destinationPath = getInstalledPluginPath();

  try {
    mkdirSync(pluginsDirectory, { recursive: true });

    writeFileAtomic(destinationPath, readFileSync(builtPluginPath, 'utf-8'));

    console.log(`  Plugin installed to: ${destinationPath}`);
    logger.info('OPENCODE', 'Plugin installed', { destination: destinationPath });

    if (options.refreshOnly) {
      refreshOpenCodeMcpEntry();
      return 0;
    }
    const registerResult = registerOpenCodePluginInConfig(openCodePluginApiFor(version));
    if (registerResult !== 0) {
      return registerResult;
    }

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to install OpenCode plugin: ${message}`);
    return 1;
  }
}

function writeOrRemoveCleanedAgentsMd(agentsMdPath: string, trimmedContent: string): void {
  if (
    trimmedContent.length === 0 ||
    trimmedContent === '# MemIndex Memory Context'
  ) {
    unlinkSync(agentsMdPath);
    console.log(`  Removed empty AGENTS.md`);
  } else {
    writeFileAtomic(agentsMdPath, trimmedContent + '\n');
    console.log(`  Cleaned context from AGENTS.md`);
  }
}

export function uninstallOpenCodePlugin(): number {
  let hasErrors = false;

  const pluginPath = getInstalledPluginPath();
  if (existsSync(pluginPath)) {
    try {
      unlinkSync(pluginPath);
      console.log(`  Removed plugin: ${pluginPath}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`  Failed to remove plugin: ${message}`);
      hasErrors = true;
    }
  }

  if (deregisterOpenCodePluginFromConfig() !== 0) {
    hasErrors = true;
  }

  if (!removeContextBlockFromAgentsMd()) {
    hasErrors = true;
  }

  return hasErrors ? 1 : 0;
}

export function removeContextBlockFromAgentsMd(): boolean {
  const agentsMdPath = getOpenCodeAgentsMdPath();
  if (!existsSync(agentsMdPath)) return true;

  let content: string;
  try {
    content = readFileSync(agentsMdPath, 'utf-8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`  Failed to read AGENTS.md: ${message}`);
    return false;
  }

  const block = findContextBlockRange(content);
  if (!block) return true;

  const trimmedContent = (
    content.slice(0, block.start).trimEnd() +
    '\n' +
    content.slice(block.end).trimStart()
  ).trim();
  try {
    writeOrRemoveCleanedAgentsMd(agentsMdPath, trimmedContent);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`  Failed to clean AGENTS.md: ${message}`);
    return false;
  }
}

export function checkOpenCodeStatus(): number {
  console.log('\nMemIndex OpenCode Integration Status\n');

  const configDirectory = getOpenCodeConfigDirectory();
  const pluginPath = getInstalledPluginPath();
  const agentsMdPath = getOpenCodeAgentsMdPath();

  console.log(`Config directory: ${configDirectory}`);
  console.log(`  Exists: ${existsSync(configDirectory) ? 'yes' : 'no'}`);
  console.log('');

  console.log(`Plugin: ${pluginPath}`);
  console.log(`  Installed: ${existsSync(pluginPath) ? 'yes' : 'no'}`);
  console.log('');

  console.log(`Context: injected by the plugin into each request's system prompt`);
  if (existsSync(agentsMdPath) && readFileSync(agentsMdPath, 'utf-8').includes(CONTEXT_TAG_OPEN)) {
    console.log(`  Leftover memindex block from an older install in ${agentsMdPath}`);
    console.log(`  (shown in every OpenCode project): re-run the install to remove it`);
  }
  console.log('');

  console.log(`MCP server (opencode.json):`);
  try {
    if (existsSync(getOpenCodeConfigPath())) {
      const config = JSON.parse(readFileSync(getOpenCodeConfigPath(), 'utf-8')) as OpenCodeConfig;
      const mcpEntry = getOpenCodeMcpEntry(config)[OPENCODE_MCP_SERVER_KEY];
      if (mcpEntry && typeof mcpEntry === 'object') {
        const command = (mcpEntry as { command?: unknown }).command;
        console.log(`  Registered: yes`);
        console.log(`  Command: ${Array.isArray(command) ? command.join(' ') : 'unknown'}`);
      } else {
        console.log(`  Registered: no`);
      }
    } else {
      console.log(`  Registered: no (${getOpenCodeConfigPath()} does not exist)`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  Registered: unknown (could not read config: ${message})`);
  }

  console.log('');
  return 0;
}

export async function installOpenCodeIntegration(): Promise<number> {
  console.log('\nInstalling MemIndex for OpenCode...\n');

  const pluginResult = installOpenCodePlugin();
  const mcpIncomplete = pluginResult === OPENCODE_MCP_REGISTRATION_INCOMPLETE;
  if (pluginResult !== 0 && !mcpIncomplete) {
    return pluginResult;
  }

  const oldContextBlockRemoved = removeContextBlockFromAgentsMd();
  if (!oldContextBlockRemoved) {
    logger.warn('OPENCODE', 'Could not remove the old memindex block from the global AGENTS.md during install', {
      path: getOpenCodeAgentsMdPath(),
    });
  }

  if (mcpIncomplete) {
    console.warn(`
OpenCode integration installed partially!

Plugin installed to: ${getInstalledPluginPath()}
MCP server: NOT registered (mcp-server.cjs not found)

Next steps:
  1. Restore the plugin build, then re-run the OpenCode install to register the MCP server
  2. Restart OpenCode to load the plugin
`);
    return OPENCODE_MCP_REGISTRATION_INCOMPLETE;
  }

  if (!oldContextBlockRemoved) {
    console.warn(`
OpenCode integration installed, but the old memindex memory block in
${getOpenCodeAgentsMdPath()} could not be removed (see above).
OpenCode shows that stale block in every project until it is deleted.
`);
    return OPENCODE_OLD_CONTEXT_BLOCK_LEFT;
  }

  console.log(`
Installation complete!

Plugin installed to: ${getInstalledPluginPath()}
Memory context: injected by the plugin into each project's requests

Next steps:
  1. Start memindex worker: npx memindex start
  2. Restart OpenCode to load the plugin
  3. Memory capture is automatic from then on
`);

  return 0;
}
