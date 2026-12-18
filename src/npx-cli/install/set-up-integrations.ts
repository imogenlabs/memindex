import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseCommentedJson } from '../../shared/commented-json.js';
import { readTomlBooleanInTable } from '../../shared/codex-toml.js';
import { copilotHooksPath } from '../../shared/copilot-paths.js';
import { kimiConfigPath, kimiMcpJsonPath } from '../../shared/kimi-paths.js';
import { museConfigDir } from '../../shared/muse-paths.js';
import { copilotCliMcpConfigPath } from '../../services/integrations/McpIntegrations.js';
import { hermesPluginDirectory } from '../../services/integrations/HermesInstaller.js';
import { piExtensionDirectory } from '../../services/integrations/PiInstaller.js';
import { ompHookDestination } from '../../services/integrations/OmpHooksInstaller.js';
import { getOpenClawMemIndexExtensionDirectory } from '../../services/integrations/OpenClawInstaller.js';

/**
 * Integrations that `npx memindex update` re-runs when MemIndex is already set up in them.
 * Each installer rewrites only MemIndex's own entries, so a re-run repairs old paths in place.
 */
export const REPAIRABLE_INTEGRATIONS = [
  'cursor', 'windsurf', 'antigravity', 'kimi', 'devin', 'muse', 'grok', 'copilot-cli',
  'hermes', 'pi', 'omp', 'openclaw', 'goose', 'warp', 'codex-cli',
] as const;

/** Set up per project or through another app's own homes, so update cannot see them; it names them instead. */
export const UPDATE_BY_HAND_INTEGRATIONS = ['roo-code', 't3code', 'dsh'] as const;

type Probe = () => boolean;

const text = (file: string): string | undefined => {
  try { return existsSync(file) ? readFileSync(file, 'utf8') : undefined; } catch { return undefined; }
};

const json = (file: string): Record<string, any> | undefined => {
  const raw = text(file);
  if (raw === undefined) return undefined;
  try {
    const value = parseCommentedJson(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined;
  } catch { return undefined; }
};

const hasServer = (file: string, key = 'mcpServers'): boolean => {
  const servers = json(file)?.[key];
  return !!servers && typeof servers === 'object' && Object.prototype.hasOwnProperty.call(servers, 'memindex');
};

const mentionsHookRunner = (file: string): boolean => /[\\/](?:hook-runner|worker-service)\.cjs/.test(text(file) ?? '');

function probes(home: string, env: NodeJS.ProcessEnv): Record<(typeof REPAIRABLE_INTEGRATIONS)[number], Probe> {
  const gemini = join(home, '.gemini');
  const codexHome = env.CODEX_HOME || join(home, '.codex');
  const grokHome = resolve(env.GROK_HOME || join(home, '.grok'));
  const devinDir = process.platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'devin')
    : join(home, '.config', 'devin');
  const gooseConfig = process.platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'config', 'config.yaml')
    : join(home, '.config', 'goose', 'config.yaml');
  return {
    cursor: () => mentionsHookRunner(join(home, '.cursor', 'hooks.json')) || hasServer(join(home, '.cursor', 'mcp.json')),
    windsurf: () => mentionsHookRunner(join(home, '.codeium', 'windsurf', 'hooks.json')),
    antigravity: () => !!json(join(gemini, 'config', 'hooks.json'))?.memindex
      || hasServer(join(gemini, 'config', 'mcp_config.json'))
      || hasServer(join(gemini, 'antigravity', 'mcp_config.json')),
    kimi: () => (text(kimiConfigPath()) ?? '').includes('# >>> memindex kimi hooks')
      || hasServer(kimiMcpJsonPath()) || /"mcp-search"/.test(text(kimiMcpJsonPath()) ?? ''),
    devin: () => mentionsHookRunner(join(devinDir, 'config.json')) || hasServer(join(devinDir, 'mcp_config.json')),
    muse: () => existsSync(join(museConfigDir(), '.memindex-install.json')),
    grok: () => json(join(grokHome, 'hooks', 'memindex.json'))?.memindexManaged === 'memindex-grok-build'
      || (text(join(grokHome, 'config.toml')) ?? '').includes('memindex'),
    'copilot-cli': () => existsSync(copilotHooksPath()) || hasServer(copilotCliMcpConfigPath()),
    hermes: () => existsSync(hermesPluginDirectory()),
    pi: () => existsSync(piExtensionDirectory()),
    omp: () => existsSync(ompHookDestination()),
    openclaw: () => existsSync(getOpenClawMemIndexExtensionDirectory()),
    goose: () => /^\s*memindex:/m.test(text(gooseConfig) ?? '') && (text(gooseConfig) ?? '').includes('mcpServers:'),
    warp: () => hasServer(join(home, '.warp', '.mcp.json')),
    'codex-cli': () => readTomlBooleanInTable(text(join(codexHome, 'config.toml')) ?? '', '[plugins."memindex@memindex-local"]', 'enabled') === true,
  };
}

/** The integrations that already hold a MemIndex entry on this machine, in a stable order. */
export function detectSetUpIntegrations(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const table = probes(home, env);
  return REPAIRABLE_INTEGRATIONS.filter(id => {
    try { return table[id](); } catch { return false; }
  });
}
