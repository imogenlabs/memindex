import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { CELLAR_RUNTIME, entryAt, isMemIndexScript, isStaleScript, normalize, repairedEntry, repairSettingsText, settingsTextParses, type RepairDeps } from './repair-settings-text.js';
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
import { devinConfigPath, devinMcpConfigPath } from '../../services/integrations/DevinHooksInstaller.js';
import { commandExists } from '../../services/integrations/CodexCliInstaller.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, expandHome } from '../../shared/paths.js';
import { findHermesPluginSource, hermesHome, hermesPluginDirectory } from '../../services/integrations/HermesInstaller.js';
import { findOmpHookSourcePath, ompHookDestination } from '../../services/integrations/OmpHooksInstaller.js';
import { findPreBuiltPluginDirectory, getOpenClawMemIndexExtensionDirectory } from '../../services/integrations/OpenClawInstaller.js';
import { discoverT3CodeProviders, t3CodeSettingsPath } from '../../services/integrations/T3CodeInstaller.js';

/**
 * How `npx memindex update` keeps MemIndex working in the other agent tools:
 * - Search settings are repaired in place: only an out-of-date MemIndex path changes, so comments,
 *   the user's own fields (a switched-off server, extra env) and every other key stay. JSON files are
 *   edited with jsonc-parser; YAML and TOML files (Goose, Grok, Hermes) have the path text replaced.
 * - Hook commands are rewritten by migrateInstalledHookCommands(); hookFiles() lets doctor see them.
 * - Tools that hold a copy of MemIndex files (Hermes, Pi, OMP, OpenClaw), Muse (whose install receipt
 *   must match its settings), Codex and T3 Code's own homes re-run their setup, only when out of date.
 */
export const SETTINGS_REPAIRED_IN_PLACE = ['cursor', 'antigravity', 'kimi', 'devin', 'copilot-cli', 'warp', 'roo-code'] as const;
export const TEXT_REPAIRED_IN_PLACE = ['goose', 'grok', 'hermes'] as const;
export const SETUP_RERUN_WHEN_OUT_OF_DATE = ['muse', 'hermes', 'pi', 'omp', 'openclaw', 'codex-cli', 't3code'] as const;
/** Set up with choices update cannot know; update and doctor name them instead. */
export const UPDATE_BY_HAND_INTEGRATIONS = ['dsh'] as const;

type SettingsId = (typeof SETTINGS_REPAIRED_IN_PLACE)[number];
type TextId = (typeof TEXT_REPAIRED_IN_PLACE)[number];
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
    // Roo Code keeps MemIndex per project, so update repairs the project it runs in.
    case 'roo-code': return [{ file: join(process.cwd(), '.roo', 'mcp.json'), entry: ['mcpServers', 'memindex'] }];
  }
}

const machine: RepairDeps = { exists: existsSync, stableRuntime: stableRuntimeFor };

export { isMemIndexScript, isStaleScript, repairSettingsText };

/**
 * Rewrites only the out-of-date paths inside MemIndex's own search entry in this tool's settings.
 * Returns the files it changed and the files it could not read as JSON. A file it may not write
 * throws, so the caller can report that tool.
 */
export function repairSettingsInPlace(id: SettingsId, home: string = homedir()): { changed: string[]; unreadable: string[] } {
  const currentServer = getMcpServerAbsolutePath();
  const changed: string[] = [];
  const unreadable: string[] = [];
  for (const { file } of settingsFiles(id, home)) {
    const raw = text(file);
    if (raw === undefined) continue;
    if (!settingsTextParses(raw)) { if (/memindex/i.test(raw)) unreadable.push(file); continue; }
  }
  for (const { file, entry } of settingsFiles(id, home)) {
    const raw = text(file);
    if (raw === undefined || unreadable.includes(file)) continue;
    const next = repairSettingsText(raw, entry, currentServer, machine);
    if (next !== raw) { writeFileAtomic(file, next); changed.push(file); }
  }
  return { changed, unreadable };
}

/** The absolute MemIndex script paths a YAML or TOML file names, as written in the file. */
function scriptTokens(content: string): string[] {
  const quoted = [...content.matchAll(/["']([^"'\r\n]+)["']/g)].map(match => match[1]);
  // An unquoted path starts the value: right after a line start, a space, =, :, [ or a quote that a
  // hook command escapes (never mid-word). An escaped closing quote's backslash is not part of it.
  const bare = (content.match(/(?<=^|[\s=:\[,"'])(?:[A-Za-z]:)?[\\/][^\s"',\]\[]+/gm) ?? []).map(token => token.replace(/\\+$/, ''));
  return [...new Set([...quoted, ...bare])]
    .filter(value => isAbsolute(value.replace(/\\\\/g, '\\')) || /^[A-Za-z]:/.test(value))
    .filter(isMemIndexScript);
}

const unescapeToken = (token: string): string => token.replace(/\\\\/g, '\\');

/** A YAML or TOML settings file that names a MemIndex script that is missing or in a version folder. */
export function settingsFileIsStale(file: string): boolean {
  const content = text(file);
  if (content === undefined) return false;
  const current = getMcpServerAbsolutePath();
  return scriptTokens(content).some(token => unescapeToken(token) !== current && isStaleScript(unescapeToken(token), existsSync));
}

/**
 * Replaces each out-of-date MemIndex script path in a YAML or TOML file with the current one, written
 * the way the file wrote it (doubled backslashes stay doubled). Nothing else in the file changes.
 */
export function repairTextPathsInPlace(file: string): boolean {
  const content = text(file);
  const current = getMcpServerAbsolutePath();
  if (content === undefined || !current) return false;
  let next = content;
  for (const token of scriptTokens(content)) {
    const path = unescapeToken(token);
    if (path === current || !isStaleScript(path, existsSync) || !/mcp-server\.cjs$/.test(path)) continue;
    const written = token.includes('\\\\') ? current.replace(/\\/g, '\\\\') : current;
    next = next.split(token).join(written);
  }
  if (next === content) return false;
  writeFileAtomic(file, next);
  return true;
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
 * Claude Code steps, so it is not refreshed twice, and a provider without MemIndex is never touched.
 */
function t3Providers(codexHome: string, claudeHome: string): { home: string; enabled: boolean; stale: boolean }[] {
  const settings = t3CodeSettingsPath();
  if (!existsSync(settings)) return [];
  const version = installedVersion();
  const own = discoverT3CodeProviders(settings).filter(provider => resolve(provider.homePath) !== resolve(provider.driver === 'codex' ? codexHome : claudeHome));
  return own.map(provider => {
    const home = resolve(provider.homePath);
    if (provider.driver === 'codex') {
      const enabled = codexPluginEnabled(provider.homePath);
      return { home, enabled, stale: enabled && codexCopyIsStale(provider.homePath) };
    }
    const enabled = json(join(provider.homePath, 'settings.json'))?.enabledPlugins?.['memindex@memindex'] === true;
    const copies = versionFolders(join(provider.homePath, 'plugins', 'cache', 'memindex', 'memindex'));
    return { home, enabled, stale: enabled && (!version || !copies.includes(version)) };
  });
}

/** The T3 Code provider homes update refreshes: their own, with MemIndex, out of date. */
export function staleT3Homes(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  try {
    return t3Providers(env.CODEX_HOME || join(home, '.codex'), env.CLAUDE_CONFIG_DIR || join(home, '.claude')).filter(p => p.stale).map(p => p.home);
  } catch { return []; }
}

interface SetupProbe { present: () => boolean; stale: () => boolean }

function setupProbes(home: string, env: NodeJS.ProcessEnv): Record<SetupId, SetupProbe> {
  const codexHome = env.CODEX_HOME || join(home, '.codex');
  const claudeHome = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const piSource = join(MARKETPLACE_ROOT, 'dist', 'pi-extension', 'index.js');
  return {
    muse: { present: () => existsSync(join(museConfigDir(), '.memindex-install.json')), stale: () => settingsFileIsStale(museSettingsPath()) },
    hermes: { present: () => existsSync(hermesPluginDirectory()), stale: () => !copyMatches(findHermesPluginSource(), hermesPluginDirectory()) },
    pi: { present: () => existsSync(piExtensionDirectory()), stale: () => !sameFile(piSource, join(piExtensionDirectory(), 'index.js')) },
    omp: {
      present: () => existsSync(ompHookDestination()),
      stale: () => { const source = findOmpHookSourcePath(); return !source || !sameFile(source, ompHookDestination()); },
    },
    openclaw: {
      present: () => existsSync(getOpenClawMemIndexExtensionDirectory()),
      stale: () => !copyMatches(findPreBuiltPluginDirectory(), join(getOpenClawMemIndexExtensionDirectory(), 'dist')),
    },
    // Without a codex command update cannot refresh the copy, so it is not counted as out of date.
    'codex-cli': { present: () => codexPluginEnabled(codexHome), stale: () => commandExists('codex') && codexCopyIsStale(codexHome) },
    t3code: { present: () => t3Providers(codexHome, claudeHome).some(p => p.enabled), stale: () => t3Providers(codexHome, claudeHome).some(p => p.stale) },
  };
}

/** The YAML or TOML file holding each tool's MemIndex search setting. */
function textFile(id: TextId, home: string, env: NodeJS.ProcessEnv): string {
  if (id === 'goose') return process.platform === 'win32'
    ? join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'config', 'config.yaml')
    : join(home, '.config', 'goose', 'config.yaml');
  if (id === 'grok') return join(resolve(env.GROK_HOME || join(home, '.grok')), 'config.toml');
  return join(hermesHome(), 'config.yaml');
}

/** The files whose hook commands update's hook step rewrites, by tool, so doctor can see them too. */
export function hookFiles(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): Record<string, string[]> {
  return {
    cursor: [join(home, '.cursor', 'hooks.json')],
    windsurf: [join(home, '.codeium', 'windsurf', 'hooks.json')],
    antigravity: [join(home, '.gemini', 'config', 'hooks.json')],
    'copilot-cli': [copilotHooksPath()],
    grok: [join(resolve(env.GROK_HOME || join(home, '.grok')), 'hooks', 'memindex.json')],
    devin: [devinConfigPath()],
    kimi: [kimiConfigPath()],
    muse: [museSettingsPath()],
  };
}

const settingsPresent = (id: SettingsId, home: string): boolean => {
  if (id === 'kimi' && (text(kimiConfigPath()) ?? '').includes('# >>> memindex kimi hooks')) return true;
  if (id === 'copilot-cli' && existsSync(copilotHooksPath())) return true;
  if (id === 'cursor' && /[\\/](?:hook-runner|worker-service)\.cjs/.test(text(join(home, '.cursor', 'hooks.json')) ?? '')) return true;
  if (id === 'antigravity' && json(join(home, '.gemini', 'config', 'hooks.json'))?.memindex) return true;
  return settingsFiles(id, home).some(({ file, entry }) => {
    const raw = text(file);
    // A settings file that names MemIndex but does not parse still counts, so update can report it.
    if (raw !== undefined && !settingsTextParses(raw)) return /memindex/i.test(raw);
    const found = entryAt(json(file), entry);
    return !!found && (id !== 'kimi' || (Array.isArray(found.args) && found.args.some(isMemIndexScript)));
  });
};

const settingsStale = (id: SettingsId, home: string): boolean => {
  const currentServer = getMcpServerAbsolutePath();
  return settingsFiles(id, home).some(({ file, entry }) => {
    const raw = text(file);
    if (raw === undefined) return false;
    // A file update cannot read is reported by the repair, so it counts here too.
    if (!settingsTextParses(raw)) return /memindex/i.test(raw);
    return repairedEntry(entryAt(json(file), entry), currentServer, machine) !== null;
  });
};

const textPresent = (id: TextId, home: string, env: NodeJS.ProcessEnv): boolean => {
  const content = text(textFile(id, home, env)) ?? '';
  if (id === 'goose') return /^\s*memindex:/m.test(content) && content.includes('mcpServers:');
  if (id === 'grok') return content.includes('memindex') || json(hookFiles(home, env).grok[0])?.memindexManaged === 'memindex-grok-build';
  return existsSync(hermesPluginDirectory()) && scriptTokens(content).length > 0;
};

// The same transcript-watch file DeepSeekHarnessInstaller registers its schema in.
const dshPresent = (): boolean =>
  /"dsh"/.test(text(expandHome(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).MEMINDEX_TRANSCRIPTS_CONFIG_PATH)) ?? '');

const safely = (check: () => boolean): boolean => { try { return check(); } catch { return false; } };

/** Every tool on this machine that has MemIndex set up, in a stable order. */
export function detectSetUpIntegrations(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const probes = setupProbes(home, env);
  const ids = [
    ...SETTINGS_REPAIRED_IN_PLACE.filter(id => safely(() => settingsPresent(id, home))),
    ...TEXT_REPAIRED_IN_PLACE.filter(id => safely(() => textPresent(id, home, env))),
    ...SETUP_RERUN_WHEN_OUT_OF_DATE.filter(id => safely(() => probes[id].present())),
    ...(safely(() => /[\\/](?:hook-runner|worker-service)\.cjs/.test(text(hookFiles(home, env).windsurf[0]) ?? '')) ? ['windsurf'] : []),
  ];
  return [...new Set(ids)];
}

export interface OutOfDateTools {
  /** Repaired by rewriting the path inside MemIndex's own JSON search entry. */
  settings: SettingsId[];
  /** Repaired by replacing the path text in a YAML or TOML file. */
  text: TextId[];
  /** Repaired by re-running the tool's own MemIndex setup. */
  setup: SetupId[];
  /** Hook commands naming a missing or version-folder script; update's hook step rewrites them. */
  hooks: string[];
  /** Set up, but update cannot repair them. */
  byHand: string[];
}

/** The tools whose MemIndex setup will not work after this update. Tools without MemIndex, and current ones, are not listed. */
export function findOutOfDateTools(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): OutOfDateTools {
  const probes = setupProbes(home, env);
  return {
    settings: SETTINGS_REPAIRED_IN_PLACE.filter(id => safely(() => settingsPresent(id, home) && settingsStale(id, home))),
    text: TEXT_REPAIRED_IN_PLACE.filter(id => safely(() => textPresent(id, home, env) && settingsFileIsStale(textFile(id, home, env)))),
    setup: SETUP_RERUN_WHEN_OUT_OF_DATE.filter(id => safely(() => probes[id].present() && probes[id].stale())),
    hooks: Object.entries(hookFiles(home, env)).filter(([, files]) => files.some(file => safely(() => settingsFileIsStale(file)))).map(([id]) => id),
    byHand: safely(dshPresent) ? ['dsh'] : [],
  };
}

/** Repairs one YAML or TOML tool in place. Returns whether its file changed. */
export function repairTextInPlace(id: TextId, home: string = homedir(), env: NodeJS.ProcessEnv = process.env): boolean {
  return repairTextPathsInPlace(textFile(id, home, env));
}

/** For doctor and tests: every tool whose MemIndex setup is out of date, its hooks included, once. */
export function detectIntegrationsNeedingRepair(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const found = findOutOfDateTools(home, env);
  return [...new Set([...found.settings, ...found.text, ...found.setup, ...found.hooks])];
}

/** The tool a hook file belongs to, for the line update prints after its hook step. */
export function toolForHookFile(file: string, home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string | null {
  const match = Object.entries(hookFiles(home, env)).find(([, files]) => files.some(candidate => resolve(candidate) === resolve(file)));
  return match ? match[0] : null;
}
