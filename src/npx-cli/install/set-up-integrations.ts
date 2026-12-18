import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { writeFileAtomic } from '../../shared/atomic-json.js';
import { parseCommentedJson } from '../../shared/commented-json.js';
import { readTomlBooleanInTable } from '../../shared/codex-toml.js';
import { copilotHooksPath } from '../../shared/copilot-paths.js';
import { kimiConfigPath, kimiMcpJsonPath } from '../../shared/kimi-paths.js';
import { museConfigDir, museSettingsPath } from '../../shared/muse-paths.js';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';
import { piExtensionDirectory } from '../../shared/pi-paths.js';
import { getMcpServerAbsolutePath, getNodeAbsolutePath } from '../../services/integrations/install-paths.js';
import { copilotCliMcpConfigPath } from '../../services/integrations/McpIntegrations.js';
import { devinMcpConfigPath } from '../../services/integrations/DevinHooksInstaller.js';
import { findHermesPluginSource, hermesHome, hermesPluginDirectory } from '../../services/integrations/HermesInstaller.js';
import { findOmpHookSourcePath, ompHookDestination } from '../../services/integrations/OmpHooksInstaller.js';
import { findPreBuiltPluginDirectory, getOpenClawMemIndexExtensionDirectory } from '../../services/integrations/OpenClawInstaller.js';
import { discoverT3CodeProviders, t3CodeSettingsPath } from '../../services/integrations/T3CodeInstaller.js';

/**
 * How `npx memindex update` keeps MemIndex working in the other agent tools:
 * - Search settings in JSON files are repaired in place: only the path inside MemIndex's own entry
 *   changes, so comments, the user's own fields (a switched-off server, extra env) and every other
 *   key stay. Hook commands are rewritten by migrateInstalledHookCommands().
 * - Tools that hold a copy of MemIndex files or a MemIndex-managed block re-run their own setup,
 *   and only when that copy or block is out of date.
 * Windsurf has hooks only, so the hook step covers it.
 */
export const SETTINGS_REPAIRED_IN_PLACE = ['cursor', 'antigravity', 'kimi', 'devin', 'copilot-cli', 'warp'] as const;
export const SETUP_RERUN_WHEN_OUT_OF_DATE = ['muse', 'grok', 'goose', 'hermes', 'pi', 'omp', 'openclaw', 'codex-cli', 't3code'] as const;

/** Set up per project, or with choices update cannot know, so the docs name them instead. */
export const UPDATE_BY_HAND_INTEGRATIONS = ['roo-code', 'dsh'] as const;

type SettingsId = (typeof SETTINGS_REPAIRED_IN_PLACE)[number];
type SetupId = (typeof SETUP_RERUN_WHEN_OUT_OF_DATE)[number];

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

/** Windows paths read the same whichever slash or doubled backslash a file used. */
const normalize = (value: string): string => value.replace(/\\\\/g, '\\').replace(/\\/g, '/');

const MEMINDEX_SCRIPT = /\/scripts\/(?:mcp-server|hook-runner|worker-service)\.cjs$/;
const VERSION_FOLDER = /\/plugins\/cache\/memindex\/memindex\//;
const CELLAR_RUNTIME = /\/Cellar\/(?:node|bun)\/[^/]+\/bin\/(node|bun)$/;

/** A path to one of MemIndex's own scripts (never someone else's server that happens to be called mcp-server.cjs). */
export const isMemIndexScript = (value: unknown): value is string =>
  typeof value === 'string' && /memindex/i.test(value) && MEMINDEX_SCRIPT.test(normalize(value));

/** A MemIndex script path that will not work after this update: missing, or inside a version folder. */
export const isStaleScript = (value: string): boolean =>
  VERSION_FOLDER.test(normalize(value)) || !existsSync(value);

/** The first `name` on PATH that is a link (Homebrew's bin/node), so it survives `brew upgrade`. */
function runtimeLinkOnPath(name: string, pathEnv = process.env.PATH ?? ''): string | null {
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    try { if (lstatSync(candidate).isSymbolicLink() && existsSync(realpathSync(candidate))) return candidate; } catch { /* next */ }
  }
  return null;
}

/** The runtime to write instead of a Homebrew version-folder runtime, or null to leave the command as it is. */
export function stableRuntimeFor(command: unknown): string | null {
  if (typeof command !== 'string') return null;
  const match = normalize(command).match(CELLAR_RUNTIME);
  if (!match) return null;
  const replacement = existsSync(command) ? getNodeAbsolutePath(command) : runtimeLinkOnPath(match[1]);
  return replacement && replacement !== command ? replacement : null;
}

interface SettingsFile { file: string; entry: string[] }

function settingsFiles(id: SettingsId, home: string): SettingsFile[] {
  const gemini = join(home, '.gemini');
  switch (id) {
    case 'cursor': return [{ file: join(home, '.cursor', 'mcp.json'), entry: ['mcpServers', 'memindex'] }];
    case 'antigravity': return [
      { file: join(gemini, 'config', 'mcp_config.json'), entry: ['mcpServers', 'memindex'] },
      { file: join(gemini, 'antigravity', 'mcp_config.json'), entry: ['mcpServers', 'memindex'] },
    ];
    case 'kimi': return [{ file: kimiMcpJsonPath(), entry: ['mcpServers', 'mcp-search'] }];
    case 'devin': return [{ file: devinMcpConfigPath(), entry: ['mcpServers', 'memindex'] }];
    case 'copilot-cli': return [{ file: copilotCliMcpConfigPath(), entry: ['mcpServers', 'memindex'] }];
    case 'warp': return [{ file: join(home, '.warp', '.mcp.json'), entry: ['mcpServers', 'memindex'] }];
  }
}

const entryAt = (document: Record<string, any> | undefined, path: string[]): Record<string, any> | undefined => {
  let value: any = document;
  for (const key of path) value = value && typeof value === 'object' ? value[key] : undefined;
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
};

/** The new args and command for one MemIndex search entry, or null when it needs nothing. */
function repairedEntry(entry: Record<string, any> | undefined, currentServer: string | null): { args?: unknown[]; command?: string } | null {
  if (!entry || !Array.isArray(entry.args) || !entry.args.some(isMemIndexScript)) return null;
  const staleArgs = entry.args.some(arg => isMemIndexScript(arg) && isStaleScript(arg));
  const runtime = stableRuntimeFor(entry.command);
  if ((!staleArgs || !currentServer) && !runtime) return null;
  return {
    ...(staleArgs && currentServer ? { args: entry.args.map(arg => isMemIndexScript(arg) && isStaleScript(arg) ? currentServer : arg) } : {}),
    ...(runtime ? { command: runtime } : {}),
  };
}

/**
 * Rewrites only the out-of-date paths inside MemIndex's own search entry in this tool's settings.
 * Returns the files it changed. A file it may not write throws, so the caller can report that tool.
 */
export function repairSettingsInPlace(id: SettingsId, home: string = homedir()): string[] {
  const currentServer = getMcpServerAbsolutePath();
  const changed: string[] = [];
  for (const { file, entry } of settingsFiles(id, home)) {
    const raw = text(file);
    if (raw === undefined) continue;
    const errors: ParseError[] = [];
    const document = parse(raw, errors, { allowTrailingComma: true });
    if (errors.length) continue;
    const repair = repairedEntry(entryAt(document, entry), currentServer);
    if (!repair) continue;
    const format = { formattingOptions: { insertSpaces: !/^\t/m.test(raw), tabSize: 2, eol: raw.includes('\r\n') ? '\r\n' : '\n' } };
    let next = raw;
    if (repair.args) next = applyEdits(next, modify(next, [...entry, 'args'], repair.args, format));
    if (repair.command) next = applyEdits(next, modify(next, [...entry, 'command'], repair.command, format));
    if (next !== raw) { writeFileAtomic(file, next); changed.push(file); }
  }
  return changed;
}

/** A text settings file (YAML, TOML) that names a MemIndex script that is missing or version-pinned, or runs it from a Homebrew version folder. */
export function settingsFileIsStale(file: string): boolean {
  const content = text(file);
  if (content === undefined) return false;
  const quoted = [...content.matchAll(/["']([^"'\r\n]+)["']/g)].map(match => match[1]);
  // An unquoted path starts the value: right after a line start, a space, =, : or [ (never mid-word).
  const bare = content.match(/(?<=^|[\s=:\[,])(?:[A-Za-z]:)?[\\/][^\s"',\]\[]+/gm) ?? [];
  const scripts = [...quoted, ...bare].filter(value => isAbsolute(value.replace(/\\\\/g, '\\')) || /^[A-Za-z]:/.test(value)).filter(isMemIndexScript);
  if (scripts.some(script => isStaleScript(script.replace(/\\\\/g, '\\')))) return true;
  return scripts.length > 0 && [...quoted, ...bare].some(value => CELLAR_RUNTIME.test(normalize(value)));
}

const sameFile = (a: string, b: string): boolean => {
  try { return readFileSync(a).equals(readFileSync(b)); } catch { return false; }
};

/** Every file in `source` is in `destination` with the same bytes. */
function copyMatches(source: string | null, destination: string): boolean {
  if (!source || !existsSync(destination)) return false;
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
  try { return walk(source).every(file => sameFile(file, join(destination, relative(source, file)))); } catch { return false; }
}

const installedVersion = (): string | undefined => {
  const version = json(join(MARKETPLACE_ROOT, 'plugin', '.claude-plugin', 'plugin.json'))?.version
    ?? json(join(MARKETPLACE_ROOT, 'plugin', '.codex-plugin', 'plugin.json'))?.version;
  return typeof version === 'string' ? version : undefined;
};

const versionFolders = (dir: string): string[] => {
  try { return readdirSync(dir); } catch { return []; }
};

/** Codex keeps its own copy of the plugin; it is out of date when no copy is the installed version. */
function codexCopyIsStale(codexHome: string): boolean {
  const version = installedVersion();
  return !version || !versionFolders(join(codexHome, 'plugins', 'cache', 'memindex-local', 'memindex')).includes(version);
}

const codexPluginEnabled = (codexHome: string): boolean =>
  readTomlBooleanInTable(text(join(codexHome, 'config.toml')) ?? '', '[plugins."memindex@memindex-local"]', 'enabled') === true;

/**
 * T3 Code can run Codex and Claude Code from homes of its own; each MemIndex copy there must be the
 * installed version. A provider using the normal ~/.codex or ~/.claude is left to the Codex and
 * Claude Code steps, so it is not refreshed twice.
 */
function t3Providers(codexHome: string, claudeHome: string): { enabled: boolean; stale: boolean }[] {
  const settings = t3CodeSettingsPath();
  if (!existsSync(settings)) return [];
  const version = installedVersion();
  const own = discoverT3CodeProviders(settings).filter(provider => resolve(provider.homePath) !== resolve(provider.driver === 'codex' ? codexHome : claudeHome));
  return own.map(provider => {
    if (provider.driver === 'codex') {
      const enabled = codexPluginEnabled(provider.homePath);
      return { enabled, stale: enabled && codexCopyIsStale(provider.homePath) };
    }
    const enabled = json(join(provider.homePath, 'settings.json'))?.enabledPlugins?.['memindex@memindex'] === true;
    const copies = versionFolders(join(provider.homePath, 'plugins', 'cache', 'memindex', 'memindex'));
    return { enabled, stale: enabled && (!version || !copies.includes(version)) };
  });
}

interface SetupProbe { present: () => boolean; stale: () => boolean }

function setupProbes(home: string, env: NodeJS.ProcessEnv): Record<SetupId, SetupProbe> {
  const codexHome = env.CODEX_HOME || join(home, '.codex');
  const claudeHome = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const grokHome = resolve(env.GROK_HOME || join(home, '.grok'));
  const grok = [join(grokHome, 'hooks', 'memindex.json'), join(grokHome, 'config.toml')];
  const gooseConfig = process.platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'config', 'config.yaml')
    : join(home, '.config', 'goose', 'config.yaml');
  const piSource = join(MARKETPLACE_ROOT, 'dist', 'pi-extension', 'index.js');
  return {
    muse: { present: () => existsSync(join(museConfigDir(), '.memindex-install.json')), stale: () => settingsFileIsStale(museSettingsPath()) },
    grok: {
      present: () => json(grok[0])?.memindexManaged === 'memindex-grok-build' || (text(grok[1]) ?? '').includes('memindex'),
      stale: () => grok.some(settingsFileIsStale),
    },
    goose: {
      present: () => /^\s*memindex:/m.test(text(gooseConfig) ?? '') && (text(gooseConfig) ?? '').includes('mcpServers:'),
      stale: () => settingsFileIsStale(gooseConfig),
    },
    hermes: {
      present: () => existsSync(hermesPluginDirectory()),
      stale: () => !copyMatches(findHermesPluginSource(), hermesPluginDirectory()) || settingsFileIsStale(join(hermesHome(), 'config.yaml')),
    },
    pi: { present: () => existsSync(piExtensionDirectory()), stale: () => !sameFile(piSource, join(piExtensionDirectory(), 'index.js')) },
    omp: {
      present: () => existsSync(ompHookDestination()),
      stale: () => { const source = findOmpHookSourcePath(); return !source || !sameFile(source, ompHookDestination()); },
    },
    openclaw: {
      present: () => existsSync(getOpenClawMemIndexExtensionDirectory()),
      stale: () => !copyMatches(findPreBuiltPluginDirectory(), join(getOpenClawMemIndexExtensionDirectory(), 'dist')),
    },
    'codex-cli': { present: () => codexPluginEnabled(codexHome), stale: () => codexCopyIsStale(codexHome) },
    t3code: { present: () => t3Providers(codexHome, claudeHome).some(p => p.enabled), stale: () => t3Providers(codexHome, claudeHome).some(p => p.stale) },
  };
}

const settingsPresent = (id: SettingsId, home: string): boolean => {
  if (id === 'kimi' && (text(kimiConfigPath()) ?? '').includes('# >>> memindex kimi hooks')) return true;
  if (id === 'copilot-cli' && existsSync(copilotHooksPath())) return true;
  if (id === 'cursor' && /[\\/](?:hook-runner|worker-service)\.cjs/.test(text(join(home, '.cursor', 'hooks.json')) ?? '')) return true;
  if (id === 'antigravity' && json(join(home, '.gemini', 'config', 'hooks.json'))?.memindex) return true;
  return settingsFiles(id, home).some(({ file, entry }) => {
    const found = entryAt(json(file), entry);
    return !!found && (id !== 'kimi' || (Array.isArray(found.args) && found.args.some(isMemIndexScript)));
  });
};

const settingsStale = (id: SettingsId, home: string): boolean => {
  const currentServer = getMcpServerAbsolutePath();
  return settingsFiles(id, home).some(({ file, entry }) => repairedEntry(entryAt(json(file), entry), currentServer) !== null);
};

const safely = (check: () => boolean): boolean => { try { return check(); } catch { return false; } };

/** Every tool on this machine that has MemIndex set up, in a stable order. */
export function detectSetUpIntegrations(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const probes = setupProbes(home, env);
  return [
    ...SETTINGS_REPAIRED_IN_PLACE.filter(id => safely(() => settingsPresent(id, home))),
    ...SETUP_RERUN_WHEN_OUT_OF_DATE.filter(id => safely(() => probes[id].present())),
  ];
}

export interface OutOfDateTools {
  /** Repaired by rewriting the path inside MemIndex's own search entry. */
  settings: SettingsId[];
  /** Repaired by re-running the tool's own MemIndex setup. */
  setup: SetupId[];
}

/** The tools whose MemIndex setup will not work after this update. Tools without MemIndex, and current ones, are not listed. */
export function findOutOfDateTools(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): OutOfDateTools {
  const probes = setupProbes(home, env);
  return {
    settings: SETTINGS_REPAIRED_IN_PLACE.filter(id => safely(() => settingsPresent(id, home) && settingsStale(id, home))),
    setup: SETUP_RERUN_WHEN_OUT_OF_DATE.filter(id => safely(() => probes[id].present() && probes[id].stale())),
  };
}

/** For tests and doctor: the same check, as one list. */
export function detectIntegrationsNeedingRepair(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const found = findOutOfDateTools(home, env);
  return [...found.settings, ...found.setup];
}

