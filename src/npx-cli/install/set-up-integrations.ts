import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseCommentedJson } from '../../shared/commented-json.js';
import { readTomlBooleanInTable } from '../../shared/codex-toml.js';
import { copilotHooksPath } from '../../shared/copilot-paths.js';
import { kimiConfigPath, kimiMcpJsonPath } from '../../shared/kimi-paths.js';
import { museConfigDir, museSettingsPath } from '../../shared/muse-paths.js';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';
import { piExtensionDirectory } from '../../shared/pi-paths.js';
import { copilotCliMcpConfigPath } from '../../services/integrations/McpIntegrations.js';
import { hermesPluginDirectory } from '../../services/integrations/HermesInstaller.js';
import { ompHookDestination } from '../../services/integrations/OmpHooksInstaller.js';
import { getOpenClawMemIndexExtensionDirectory } from '../../services/integrations/OpenClawInstaller.js';

/**
 * Integrations that `npx memindex update` can repair by re-running their own installer, which
 * rewrites only MemIndex's entries. Windsurf is left out: it has hooks only, which
 * migrateInstalledHookCommands() already rewrites, and its installer writes context into the
 * folder update runs from.
 */
export const REPAIRABLE_INTEGRATIONS = [
  'cursor', 'antigravity', 'kimi', 'devin', 'muse', 'grok', 'copilot-cli',
  'hermes', 'pi', 'omp', 'openclaw', 'goose', 'warp', 'codex-cli',
] as const;
type RepairableId = (typeof REPAIRABLE_INTEGRATIONS)[number];

/** Set up per project or inside another app's own homes, so update cannot see them. */
export const UPDATE_BY_HAND_INTEGRATIONS = ['roo-code', 't3code', 'dsh'] as const;

interface Probe {
  /** MemIndex is set up in this tool. */
  present: () => boolean;
  /** MemIndex's files in this tool are out of date, so update re-runs its installer. */
  stale: () => boolean;
}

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

const MEMINDEX_SCRIPT = /[\\/]scripts[\\/](?:mcp-server|hook-runner|worker-service)\.cjs$/;

/** A server entry that starts MemIndex's own search script, wherever that script lived. */
const startsMemIndexSearch = (entry: unknown): boolean => {
  const args = (entry as { args?: unknown } | undefined)?.args;
  return Array.isArray(args) && args.some(arg => typeof arg === 'string' && /memindex/i.test(arg) && /[\\/]scripts[\\/]mcp-server\.cjs$/.test(arg));
};

const mentionsHookRunner = (file: string): boolean => /[\\/](?:hook-runner|worker-service)\.cjs/.test(text(file) ?? '');

const SCRIPT_PATHS = /(?:[A-Za-z]:)?[\\/][^"'\s,\]\[]*?[\\/]scripts[\\/](?:mcp-server|hook-runner|worker-service)\.cjs/g;
const VERSION_FOLDER = /[\\/]plugins[\\/]cache[\\/]memindex[\\/]memindex[\\/]/;
const CELLAR_RUNTIME = /[\\/]Cellar[\\/](?:node|bun)[\\/][^\\/"'\s]+[\\/]bin[\\/](?:node|bun)\b/;

/**
 * A settings file is out of date when it names a MemIndex script that is missing or sits in a
 * folder named by version, or starts it with a Homebrew runtime inside a folder named by version.
 */
export function settingsFileIsStale(file: string): boolean {
  const content = text(file);
  if (content === undefined) return false;
  const scripts = content.match(SCRIPT_PATHS) ?? [];
  if (scripts.some(script => MEMINDEX_SCRIPT.test(script) && (VERSION_FOLDER.test(script) || !existsSync(script)))) return true;
  return scripts.length > 0 && CELLAR_RUNTIME.test(content);
}

const anyStale = (...files: string[]) => () => files.some(settingsFileIsStale);
const always = () => true;

/** Codex keeps its own copy of the plugin; it is out of date when no copy matches the installed version. */
function codexCopyIsStale(codexHome: string): boolean {
  const versions = (() => {
    try { return readdirSync(join(codexHome, 'plugins', 'cache', 'memindex-local', 'memindex')); } catch { return []; }
  })();
  const installed = json(join(MARKETPLACE_ROOT, 'plugin', '.codex-plugin', 'plugin.json'))?.version;
  return typeof installed !== 'string' || !versions.includes(installed);
}

function probes(home: string, env: NodeJS.ProcessEnv): Record<RepairableId, Probe> {
  const gemini = join(home, '.gemini');
  const codexHome = env.CODEX_HOME || join(home, '.codex');
  const grokHome = resolve(env.GROK_HOME || join(home, '.grok'));
  const devinDir = process.platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'devin')
    : join(home, '.config', 'devin');
  const gooseConfig = process.platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'config', 'config.yaml')
    : join(home, '.config', 'goose', 'config.yaml');
  const cursor = [join(home, '.cursor', 'hooks.json'), join(home, '.cursor', 'mcp.json')];
  const antigravity = [join(gemini, 'config', 'hooks.json'), join(gemini, 'config', 'mcp_config.json'), join(gemini, 'antigravity', 'mcp_config.json')];
  const devin = [join(devinDir, 'config.json'), join(devinDir, 'mcp_config.json')];
  const grok = [join(grokHome, 'hooks', 'memindex.json'), join(grokHome, 'config.toml')];
  const warp = join(home, '.warp', '.mcp.json');
  return {
    cursor: { present: () => mentionsHookRunner(cursor[0]) || hasServer(cursor[1]), stale: anyStale(...cursor) },
    antigravity: {
      present: () => !!json(antigravity[0])?.memindex || hasServer(antigravity[1]) || hasServer(antigravity[2]),
      stale: anyStale(...antigravity),
    },
    kimi: {
      present: () => (text(kimiConfigPath()) ?? '').includes('# >>> memindex kimi hooks')
        || startsMemIndexSearch(json(kimiMcpJsonPath())?.mcpServers?.['mcp-search']),
      stale: anyStale(kimiConfigPath(), kimiMcpJsonPath()),
    },
    devin: { present: () => mentionsHookRunner(devin[0]) || hasServer(devin[1]), stale: anyStale(...devin) },
    muse: { present: () => existsSync(join(museConfigDir(), '.memindex-install.json')), stale: anyStale(museSettingsPath()) },
    grok: {
      present: () => json(grok[0])?.memindexManaged === 'memindex-grok-build' || (text(grok[1]) ?? '').includes('memindex'),
      stale: anyStale(...grok),
    },
    'copilot-cli': {
      present: () => existsSync(copilotHooksPath()) || hasServer(copilotCliMcpConfigPath()),
      stale: anyStale(copilotHooksPath(), copilotCliMcpConfigPath()),
    },
    // These hold a copy of MemIndex files, refreshed on every update; they have no user settings to keep.
    hermes: { present: () => existsSync(hermesPluginDirectory()), stale: always },
    pi: { present: () => existsSync(piExtensionDirectory()), stale: always },
    omp: { present: () => existsSync(ompHookDestination()), stale: always },
    openclaw: { present: () => existsSync(getOpenClawMemIndexExtensionDirectory()), stale: always },
    goose: {
      present: () => /^\s*memindex:/m.test(text(gooseConfig) ?? '') && (text(gooseConfig) ?? '').includes('mcpServers:'),
      stale: anyStale(gooseConfig),
    },
    warp: { present: () => hasServer(warp), stale: anyStale(warp) },
    'codex-cli': {
      present: () => readTomlBooleanInTable(text(join(codexHome, 'config.toml')) ?? '', '[plugins."memindex@memindex-local"]', 'enabled') === true,
      stale: () => codexCopyIsStale(codexHome),
    },
  };
}

/** The integrations that already hold a MemIndex entry on this machine, in a stable order. */
export function detectSetUpIntegrations(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const table = probes(home, env);
  return REPAIRABLE_INTEGRATIONS.filter(id => {
    try { return table[id].present(); } catch { return false; }
  });
}

/**
 * The integrations `npx memindex update` re-runs: set up here and out of date. A tool whose
 * MemIndex entries already point at existing, stable paths is left alone, so a change the user
 * made to that entry survives the update.
 */
export function detectIntegrationsNeedingRepair(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const table = probes(home, env);
  return REPAIRABLE_INTEGRATIONS.filter(id => {
    try { return table[id].present() && table[id].stale(); } catch { return false; }
  });
}
