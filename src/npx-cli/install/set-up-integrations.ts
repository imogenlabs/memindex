import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { CELLAR_RUNTIME, entryAt, isMemIndexScript, isStaleScript, normalize, parseSettingsJson, repairedEntry, repairSettingsText, settingsTextParses, type RepairDeps } from './repair-settings-text.js';
import { writeFileAtomic, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { fileIsWritable } from '../../shared/file-writable.js';
import { readTomlBooleanInTable } from '../../shared/codex-toml.js';
import { codexHooksTurnedOff } from '../../services/integrations/CodexCliInstaller.js';
import { copilotHooksPath } from '../../shared/copilot-paths.js';
import { kimiConfigPath, kimiMcpJsonPath } from '../../shared/kimi-paths.js';
import { museConfigDir, museSettingsPath } from '../../shared/muse-paths.js';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';
import { piExtensionDirectory } from '../../shared/pi-paths.js';
import { getHookScriptAbsolutePath, getMcpServerAbsolutePath, getWorkerServiceAbsolutePath, stableRuntimeFor } from '../../services/integrations/install-paths.js';
import { getOpenCodeConfigPath } from '../../services/integrations/OpenCodeInstaller.js';
import { resolveMuseAgentWorkerScript, resolveSystemdUserUnitPath } from '../../services/integrations/MuseAgentInstaller.js';
import { migrateInstalledHookCommands } from './migrate-hook-commands.js';
import { copilotCliMcpConfigPath } from '../../services/integrations/McpIntegrations.js';
import { devinConfigPath, devinMcpConfigPath } from '../../services/integrations/DevinHooksInstaller.js';
import { GROK_MCP_BEGIN, GROK_MCP_END } from '../../services/integrations/GrokHooksInstaller.js';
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
 * - Tools that hold a copy of MemIndex files (Hermes, Pi, OMP, OpenClaw), Codex and T3 Code's own
 *   homes re-run their setup, only when out of date. Muse's search entry is repaired in place and its
 *   install receipt is told, so uninstall still owns the entry.
 */
export const SETTINGS_REPAIRED_IN_PLACE = ['cursor', 'antigravity', 'kimi', 'devin', 'copilot-cli', 'warp', 'roo-code', 'muse'] as const;
export const TEXT_REPAIRED_IN_PLACE = ['goose', 'grok', 'hermes'] as const;
export const SETUP_RERUN_WHEN_OUT_OF_DATE = ['hermes', 'pi', 'omp', 'openclaw', 'codex-cli', 't3code', 'opencode', 'muse-agent'] as const;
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
    const value = parseSettingsJson(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined;
  } catch { return undefined; }
};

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
    case 'muse': return [{ file: museSettingsPath(), entry: ['mcp_servers', 'mcp-search'] }];
  }
}

const machine: RepairDeps = { exists: existsSync, stableRuntime: stableRuntimeFor };

export { isMemIndexScript, isStaleScript, repairSettingsText };

/**
 * Rewrites only the out-of-date paths inside MemIndex's own search entry in this tool's settings.
 * Returns the files it changed and the files it could not read as JSON. A file it may not write
 * throws, so the caller can report that tool.
 */
export function repairSettingsInPlace(id: SettingsId, home: string = homedir()): { changed: string[]; unreadable: string[]; unwritable: string[] } {
  const currentServer = getMcpServerAbsolutePath();
  const changed: string[] = [];
  const unreadable: string[] = [];
  const unwritable: string[] = [];
  for (const { file } of settingsFiles(id, home)) {
    const raw = text(file);
    if (raw === undefined) continue;
    if (!settingsTextParses(raw)) { if (/memindex/i.test(raw)) unreadable.push(file); continue; }
  }
  for (const { file, entry } of settingsFiles(id, home)) {
    const raw = text(file);
    if (raw === undefined || unreadable.includes(file)) continue;
    const next = repairSettingsText(raw, entry, currentServer, machine);
    if (next === raw) continue;
    if (!writable(file)) { unwritable.push(file); continue; }
    if (id === 'muse') {
      const original = entryAt(json(file), entry);
      const pending = museReceiptAddition(original, repairedEntry(original, currentServer, machine));
      if (pending) {
        if (!writable(pending.receiptPath)) { unwritable.push(pending.receiptPath); continue; }
        pending.receipt.mcp.push(pending.addition);
        try { writeJsonFileAtomic(pending.receiptPath, pending.receipt); }
        catch (error) { if (isWriteRefused(error)) { unwritable.push(pending.receiptPath); continue; } throw error; }
      }
    }
    try { writeFileAtomic(file, next); changed.push(file); }
    catch (error) { if (isWriteRefused(error)) unwritable.push(file); else throw error; }
  }
  return { changed, unreadable, unwritable };
}

/**
 * MemIndex's own block in a YAML or TOML settings file, as [start, end): Grok's marked block, or the
 * `memindex:` entry under `mcpServers:` (Goose) or `mcp_servers:` (Hermes). Nothing outside it is
 * read or changed.
 */
function memindexBlock(content: string, id: TextId): [number, number] | null {
  if (id === 'grok') {
    const begin = content.indexOf(GROK_MCP_BEGIN);
    const end = begin < 0 ? -1 : content.indexOf(GROK_MCP_END, begin);
    return begin >= 0 && end > begin ? [begin, end] : null;
  }
  const blockAfter = (match: RegExpExecArray | null, from: number): [number, number] | null => {
    if (!match) return null;
    const indent = match[1].length;
    let end = from + match.index + match[0].length;
    for (const line of content.slice(end).split(/(?<=\n)/)) {
      if (line.trim() && line.length - line.trimStart().length <= indent) break;
      end += line.length;
    }
    return [from + match.index, end];
  };
  const parent = blockAfter(/^([ \t]*)(?:mcpServers|mcp_servers):[ \t]*\r?\n/m.exec(content), 0);
  if (!parent) return null;
  const inside = content.slice(parent[0], parent[1]);
  return blockAfter(/^([ \t]+)memindex:[ \t]*\r?\n/m.exec(inside), parent[0]);
}

const unescapeDoubleQuoted = (value: string): string => value.replace(/\\(["\\])/g, '$1');
const encodeDoubleQuoted = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * Replaces stale MemIndex script paths and Homebrew version runtimes in one YAML or TOML line,
 * skipping comments and encoding each replacement to match the surrounding quote syntax.
 */
function repairTextLine(line: string, isToml: boolean, replaceValue: (path: string) => string | null): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '#' && (isToml || i === 0 || /\s/.test(line[i - 1]))) {
      out += line.slice(i);
      break;
    }
    if (isToml && (line.startsWith("'''", i) || line.startsWith('"""', i))) {
      const quotes = line.slice(i, i + 3);
      const close = line.indexOf(quotes, i + 3);
      if (close < 0) { out += line.slice(i); break; }
      const inner = line.slice(i + 3, close);
      const replacement = replaceValue(ch === '"' ? unescapeDoubleQuoted(inner) : inner);
      out += replacement === null ? line.slice(i, close + 3)
        : quotes + (ch === '"' ? encodeDoubleQuoted(replacement).slice(1, -1) : replacement) + quotes;
      i = close + 3;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') {
        if (line[j] === '\\' && j + 1 < line.length) j += 2;
        else j++;
      }
      if (j < line.length) {
        const inner = line.slice(i + 1, j);
        const replacement = replaceValue(unescapeDoubleQuoted(inner));
        out += replacement !== null ? encodeDoubleQuoted(replacement) : line.slice(i, j + 1);
        i = j + 1;
        continue;
      }
      out += line.slice(i);
      break;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "'") {
          if (!isToml && line[j + 1] === "'") { j += 2; continue; }
          break;
        }
        j++;
      }
      if (j < line.length) {
        const inner = line.slice(i + 1, j);
        const unescaped = isToml ? inner : inner.replace(/''/g, "'");
        const replacement = replaceValue(unescaped);
        if (replacement !== null) {
          out += !replacement.includes("'")
            ? `'${replacement}'`
            : isToml ? encodeDoubleQuoted(replacement) : `'${replacement.replace(/'/g, "''")}'`;
        } else {
          out += line.slice(i, j + 1);
        }
        i = j + 1;
        continue;
      }
      out += line.slice(i);
      break;
    }
    if (/[\s:=\-\[\],]/.test(ch)) {
      out += ch;
      i++;
      continue;
    }
    let j = i;
    while (j < line.length && !/[\s"'\]\[,\r\n]/.test(line[j])) {
      if (line[j] === '#' && (isToml || (j > 0 && /\s/.test(line[j - 1])))) break;
      j++;
    }
    const token = line.slice(i, j);
    const replacement = replaceValue(token);
    if (replacement !== null) {
      out += /[\s"'#:\[\],\\]/.test(replacement) ? encodeDoubleQuoted(replacement) : replacement;
    } else {
      out += token;
    }
    i = j;
  }
  return out;
}

/** The YAML or TOML text with MemIndex's out-of-date script paths and Homebrew version runtime replaced, inside its own block. */
function repairTextBlock(content: string, id: TextId, current: string | null): string {
  const range = memindexBlock(content, id);
  if (!range) return content;
  const normalizedCurrent = current ? normalize(current) : null;
  const replaceValue = (path: string): string | null => {
    if (current && /mcp-server\.cjs$/.test(normalize(path)) && isMemIndexScript(path) && normalize(path) !== normalizedCurrent && isStaleScript(path, existsSync)) {
      return current;
    }
    return stableRuntimeFor(path);
  };
  const isToml = id === 'grok';
  // Text under a YAML `>` or `|` is the value itself: quotes added there would become part of the path.
  let blockTextUnder = -1;
  const block = content.slice(range[0], range[1]).split(/(?<=\n)/).map(line => {
    const value = line.trim();
    if (!isToml && blockTextUnder >= 0) {
      if (!value) return line;
      if (line.length - line.trimStart().length > blockTextUnder) {
        const replacement = replaceValue(value);
        return replacement === null ? line : line.replace(value, () => replacement);
      }
    }
    blockTextUnder = !isToml && /(?:^|[\s:-])[|>][-+\d]*(?:\s+#.*)?$/.test(value) ? line.length - line.trimStart().length : -1;
    return repairTextLine(line, isToml, replaceValue);
  }).join('');
  return content.slice(0, range[0]) + block + content.slice(range[1]);
}

/** A YAML or TOML settings file whose MemIndex block names an out-of-date script or a Homebrew version runtime. */
export function settingsFileIsStale(file: string, id: TextId): boolean {
  const content = text(file);
  // With no installed copy to point at, any out-of-date path still counts: a stand-in shows the change.
  return content !== undefined && repairTextBlock(content, id, getMcpServerAbsolutePath() ?? '\u0000none') !== content;
}

/** Repairs MemIndex's block in a YAML or TOML file in place. Nothing outside the block changes. */
export function repairTextPathsInPlace(file: string, id: TextId): boolean {
  const content = text(file);
  if (content === undefined) return false;
  const next = repairTextBlock(content, id, getMcpServerAbsolutePath());
  if (next === content) return false;
  writeFileAtomic(file, next);
  return true;
}

/**
 * Muse's uninstall removes the search entry only when it equals one its receipt lists, so the
 * installer's own entry with the repaired args/command is added to the receipt alongside the old
 * entry before settings are written. An entry the user changed stays theirs, as it was before.
 */
function museReceiptAddition(
  original: Record<string, any> | undefined,
  repair: { args?: [number, string][]; command?: string } | null,
): { receiptPath: string; receipt: Record<string, any>; addition: Record<string, any> } | null {
  if (!original || !repair) return null;
  const receiptPath = join(museConfigDir(), '.memindex-install.json');
  const receipt = json(receiptPath);
  if (!receipt || !Array.isArray(receipt.mcp)) return null;
  const originalJson = JSON.stringify(original);
  if (!receipt.mcp.some((owned: unknown) => JSON.stringify(owned) === originalJson)) return null;
  const nextArgs = Array.isArray(original.args) ? [...original.args] : original.args;
  if (Array.isArray(nextArgs)) {
    for (const [index, value] of repair.args ?? []) nextArgs[index] = value;
  }
  const addition = { ...original, ...(repair.args ? { args: nextArgs } : {}), ...(repair.command ? { command: repair.command } : {}) };
  const additionJson = JSON.stringify(addition);
  if (receipt.mcp.some((owned: unknown) => JSON.stringify(owned) === additionJson)) return null;
  return { receiptPath, receipt, addition };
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

function pluginCopyIsComplete(dir: string, driver: 'codex' | 'claudeAgent'): boolean {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
  const files = [
    '.mcp.json',
    'scripts/worker-service.cjs',
    'scripts/hook-runner.cjs',
    'scripts/mcp-server.cjs',
    ...(driver === 'codex'
      ? ['.codex-plugin/plugin.json', 'hooks/codex-hooks.json']
      : ['.claude-plugin/plugin.json', 'hooks/hooks.json']),
  ];
  return files.every(file => existsSync(join(dir, file)));
}

/** Codex keeps its own copy of the plugin; it is out of date when no complete copy is the installed version. */
function codexCopyIsStale(codexHome: string): boolean {
  const version = installedVersion();
  const cache = join(codexHome, 'plugins', 'cache', 'memindex-local');
  return !version || !pluginCopyIsComplete(join(cache, 'memindex', version), 'codex')
    || (!codexHooksTurnedOff(codexHome) && !codexHooksCopyIsCurrent(join(cache, 'memindex-hooks')));
}

/** The hooks plugin has its own version, which moves only when the hooks themselves change. */
function codexHooksCopyIsCurrent(cache: string): boolean {
  const source = join(MARKETPLACE_ROOT, 'integrations', 'codex-hooks');
  const version = json(join(source, '.codex-plugin', 'plugin.json'))?.version;
  return typeof version === 'string' && copyMatches(source, join(cache, version));
}

const codexPluginEnabled = (codexHome: string): boolean =>
  readTomlBooleanInTable(text(join(codexHome, 'config.toml')) ?? '', '[plugins."memindex@memindex-local"]', 'enabled') === true;

/**
 * T3 Code can run Codex and Claude Code from homes of its own; each MemIndex copy there must be the
 * installed version. A provider using the normal ~/.codex or ~/.claude is left to the Codex and
 * Claude Code steps, so it is not refreshed twice, and a provider without MemIndex is never touched.
 * Antigravity's hooks there are repaired with the other hook files.
 */
function t3Providers(codexHome: string, claudeHome: string): { driver: 'codex' | 'claudeAgent'; home: string; enabled: boolean; stale: boolean }[] {
  const settings = t3CodeSettingsPath();
  if (!existsSync(settings)) return [];
  const version = installedVersion();
  const own = discoverT3CodeProviders(settings).filter(provider => provider.driver !== 'antigravity' && resolve(provider.homePath) !== resolve(provider.driver === 'codex' ? codexHome : claudeHome));
  return own.map(provider => {
    const home = resolve(provider.homePath);
    if (provider.driver === 'codex') {
      const enabled = codexPluginEnabled(provider.homePath);
      return { driver: 'codex', home, enabled, stale: enabled && codexCopyIsStale(provider.homePath) };
    }
    const enabled = json(join(provider.homePath, 'settings.json'))?.enabledPlugins?.['memindex@memindex'] === true;
    const copyDir = version ? join(provider.homePath, 'plugins', 'cache', 'memindex', 'memindex', version) : null;
    return { driver: 'claudeAgent', home, enabled, stale: enabled && (!copyDir || !pluginCopyIsComplete(copyDir, 'claudeAgent')) };
  });
}

/** The T3 Code providers update refreshes: their own homes, with MemIndex, out of date. */
export function staleT3Providers(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): Array<{ driver: 'codex' | 'claudeAgent'; homePath: string }> {
  try {
    return t3Providers(env.CODEX_HOME || join(home, '.codex'), env.CLAUDE_CONFIG_DIR || join(home, '.claude'))
      .filter(p => p.stale)
      .map(p => ({ driver: p.driver, homePath: p.home }));
  } catch { return []; }
}

interface SetupProbe { present: () => boolean; stale: () => boolean }

/** OpenCode's MemIndex `command` list, when it is a local entry that starts MemIndex's script. */
function openCodeCommand(): unknown[] | null {
  const entry = json(getOpenCodeConfigPath())?.mcp?.memindex;
  return entry?.type === 'local' && Array.isArray(entry.command) && entry.command.some(isMemIndexScript) ? entry.command : null;
}

/** A command that runs an out-of-date MemIndex script, or starts from a Homebrew version runtime. */
function commandIsStale(items: unknown[], current: string | null): boolean {
  const normalizedCurrent = current ? normalize(current) : null;
  return items.some((item, index) =>
    (isMemIndexScript(item) && normalize(item) !== normalizedCurrent && isStaleScript(item, existsSync)) || (index === 0 && stableRuntimeFor(item) !== null));
}

function setupProbes(home: string, env: NodeJS.ProcessEnv): Record<SetupId, SetupProbe> {
  const codexHome = env.CODEX_HOME || join(home, '.codex');
  const claudeHome = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const piSource = join(MARKETPLACE_ROOT, 'dist', 'pi-extension', 'index.js');
  return {
    // OpenCode: its MemIndex entry names MemIndex's script in a `command` list, refreshed by its own update step.
    opencode: { present: () => openCodeCommand() !== null, stale: () => commandIsStale(openCodeCommand() ?? [], getMcpServerAbsolutePath()) },
    // The Muse agent's Linux worker service names worker-service.cjs in its ExecStart line.
    'muse-agent': {
      present: () => hookScriptPaths(text(resolveSystemdUserUnitPath(env)) ?? '').some(isMemIndexScript),
      stale: () => commandIsStale(hookScriptPaths(text(resolveSystemdUserUnitPath(env)) ?? ''), resolveMuseAgentWorkerScript(env)),
    },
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
    // Out of date whether or not codex runs here; update says when it cannot refresh it.
    'codex-cli': { present: () => codexPluginEnabled(codexHome), stale: () => codexCopyIsStale(codexHome) },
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

/**
 * The tools whose hook commands update's hook step would rewrite, from a dry run of that same step,
 * so doctor and update agree on every file and every way a command is written.
 */
function hooksNeedingRepair(home: string, env: NodeJS.ProcessEnv): string[] {
  return [...new Set(hookFilesNeedingRepair(home, env).map(file => toolForHookFile(file)).filter((id): id is string => id !== null))];
}

/** The hook files update's hook step would rewrite, plus any unreadable hook files and post-migration previews. */
function inspectHookFiles(home: string, env: NodeJS.ProcessEnv): { pending: string[]; unreadable: string[]; dryRunAfter: Map<string, string> } {
  const hookScript = getHookScriptAbsolutePath();
  const unreadable: string[] = [];
  const dryRunAfter = new Map<string, string>();
  if (!hookScript) return { pending: [], unreadable, dryRunAfter };
  try {
    const pending = migrateInstalledHookCommands({ hookScriptPath: hookScript, home, env, dryRun: true, unreadable, dryRunAfter });
    return { pending, unreadable, dryRunAfter };
  } catch {
    return { pending: [], unreadable, dryRunAfter };
  }
}

/** The hook files update's hook step would rewrite, from a dry run of that step. */
function hookFilesNeedingRepair(home: string, env: NodeJS.ProcessEnv): string[] {
  return inspectHookFiles(home, env).pending;
}

const settingsPresent = (id: SettingsId, home: string): boolean => {
  if (id === 'kimi' && (text(kimiConfigPath()) ?? '').includes('# >>> memindex kimi hooks')) return true;
  if (id === 'copilot-cli' && existsSync(copilotHooksPath())) return true;
  if (id === 'cursor' && /[\\/](?:hook-runner|worker-service)\.cjs/.test(text(join(home, '.cursor', 'hooks.json')) ?? '')) return true;
  if (id === 'antigravity' && json(join(home, '.gemini', 'config', 'hooks.json'))?.memindex) return true;
  if (id === 'muse' && existsSync(join(museConfigDir(), '.memindex-install.json'))) return true;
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
  if (id === 'grok') return content.includes('memindex') || json(join(resolve(env.GROK_HOME || join(home, '.grok')), 'hooks', 'memindex.json'))?.memindexManaged === 'memindex-grok-build';
  return existsSync(hermesPluginDirectory()) && memindexBlock(content, 'hermes') !== null;
};

// The same transcript-watch file DeepSeekHarnessInstaller registers its schema in.
const dshPresent = (): boolean =>
  /"dsh"/.test(text(expandHome(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }).MEMINDEX_TRANSCRIPTS_CONFIG_PATH)) ?? '');

const safely = (check: () => boolean): boolean => { try { return check(); } catch { return false; } };

/** Every tool on this machine that has MemIndex set up, in a stable order. */
export function detectSetUpIntegrations(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const probes = setupProbes(home, env);
  const ids = [
    ...SETTINGS_REPAIRED_IN_PLACE.filter(id => safely(() => settingsPresent(id, home))),
    ...TEXT_REPAIRED_IN_PLACE.filter(id => safely(() => textPresent(id, home, env))),
    ...SETUP_RERUN_WHEN_OUT_OF_DATE.filter(id => safely(() => probes[id].present())),
    ...(safely(() => /[\\/](?:hook-runner|worker-service)\.cjs/.test(text(join(home, '.codeium', 'windsurf', 'hooks.json')) ?? '')) ? ['windsurf'] : []),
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
  /** Files update will not change and the user must fix by hand. */
  manual: ManualFix[];
}

/** The tools whose MemIndex setup will not work after this update. Tools without MemIndex, and current ones, are not listed. */
export function findOutOfDateTools(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): OutOfDateTools {
  const probes = setupProbes(home, env);
  const settings = SETTINGS_REPAIRED_IN_PLACE.filter(id => safely(() => settingsPresent(id, home) && settingsStale(id, home)));
  const textIds = TEXT_REPAIRED_IN_PLACE.filter(id => safely(() => textPresent(id, home, env) && settingsFileIsStale(textFile(id, home, env), id)));
  return {
    settings,
    text: textIds,
    setup: SETUP_RERUN_WHEN_OUT_OF_DATE.filter(id => safely(() => probes[id].present() && probes[id].stale())),
    hooks: hooksNeedingRepair(home, env),
    byHand: safely(dshPresent) ? ['dsh'] : [],
    manual: [
      ...orNone(() => settingsToFixByHand(home, env, { settings, text: textIds })),
      ...orNone(() => hooksToEditByHand(home, env)),
    ],
  };
}

/** A path under the home folder, written with ~ so the line stays short. */
export function shortPath(file: string): string {
  const home = homedir();
  return file === home || file.startsWith(home + sep) ? '~' + file.slice(home.length) : file;
}

const orNone = <T>(fn: () => T[]): T[] => { try { return fn(); } catch { return []; } };

/** Something only the user can fix: the problem in a few plain words, the file, and what to do. */
export interface ManualFix { id: string; file: string; problem: string; fix: string }

export const writable = fileIsWritable;

/**
 * Settings files update will not change: JSON that names MemIndex but does not parse, and out-of-date
 * settings in a folder update may not write.
 */
function settingsToFixByHand(home: string, env: NodeJS.ProcessEnv, outOfDate: { settings: string[]; text: TextId[] }): ManualFix[] {
  const fixes: ManualFix[] = [];
  for (const id of SETTINGS_REPAIRED_IN_PLACE) {
    for (const { file, entry } of settingsFiles(id, home)) {
      const raw = text(file);
      if (raw === undefined) continue;
      if (/memindex/i.test(raw) && !settingsTextParses(raw)) {
        fixes.push({ id, file, problem: 'its settings file is not valid JSON', fix: 'Fix it by hand, then run npx memindex@latest update.' });
      } else if (outOfDate.settings.includes(id) && !writable(file) && repairSettingsText(raw, entry, getMcpServerAbsolutePath(), machine) !== raw) {
        fixes.push({ id, file, problem: 'its settings file cannot be written', fix: 'Make it writable, then run npx memindex@latest update.' });
      } else if (id === 'muse' && outOfDate.settings.includes(id)) {
        const original = entryAt(json(file), entry);
        const pending = museReceiptAddition(original, repairedEntry(original, getMcpServerAbsolutePath(), machine));
        if (pending && !writable(pending.receiptPath)) {
          fixes.push({ id, file: pending.receiptPath, problem: 'its settings file cannot be written', fix: 'Make it writable, then run npx memindex@latest update.' });
        }
      }
    }
  }
  for (const id of outOfDate.text) {
    const file = textFile(id, home, env);
    if (!writable(file)) fixes.push({ id, file, problem: 'its settings file cannot be written', fix: 'Make it writable, then run npx memindex@latest update.' });
  }
  return fixes;
}

/**
 * The MemIndex hook and worker script paths a hook file names, read as the hook step reads them: a
 * quoted path is one piece, spaces and all; an unquoted path ends at a space.
 */
export function hookScriptPaths(content: string): string[] {
  const plain = content.replace(/\\(["\\])/g, '$1');
  const script = String.raw`[\\/]scripts[\\/](?:hook-runner|worker-service)\.cjs`;
  const quoted = [...plain.matchAll(new RegExp(String.raw`["']((?:[A-Za-z]:)?[\\/][^"'\r\n]*?${script})["']`, 'g'))].map(match => match[1]);
  const bare = [...plain.matchAll(new RegExp(String.raw`(?<=^|[\s=:\[,])((?:[A-Za-z]:)?[\\/][^"'\s,\]\[]*?${script})(?=[\s"',\]]|$)`, 'gm'))].map(match => match[1]);
  return [...new Set([...quoted, ...bare])];
}

/** Every hook file the hook step reads, by tool. */
function allHookFiles(home: string, env: NodeJS.ProcessEnv): [string, string][] {
  return [
    ['cursor', join(home, '.cursor', 'hooks.json')],
    ['windsurf', join(home, '.codeium', 'windsurf', 'hooks.json')],
    ['antigravity', join(home, '.gemini', 'config', 'hooks.json')],
    ['gemini-cli', join(env.GEMINI_CLI_HOME?.trim() ? resolve(env.GEMINI_CLI_HOME.trim()) : home, '.gemini', 'settings.json')],
    ['copilot-cli', copilotHooksPath()],
    ['grok', join(resolve(env.GROK_HOME || join(home, '.grok')), 'hooks', 'memindex.json')],
    ['devin', devinConfigPath()],
    ['kimi', kimiConfigPath()],
    ['muse', museSettingsPath()],
  ];
}

/**
 * Hook commands that run a MemIndex script that is gone, written in a form the hook step does not
 * rewrite (a command the user wrapped, say). Doctor and update name the file and the exact change.
 */
function hooksToEditByHand(home: string, env: NodeJS.ProcessEnv): ManualFix[] {
  const { pending, unreadable, dryRunAfter } = inspectHookFiles(home, env);
  const blocked: ManualFix[] = pending.filter(file => !fileIsWritable(file)).map(file => ({
    id: toolForHookFile(file) ?? 'hooks', file,
    problem: 'its hook file cannot be written', fix: 'Make it writable, then run npx memindex@latest update.',
  }));
  const cannotRead: ManualFix[] = unreadable.map(file => ({
    id: toolForHookFile(file) ?? 'hooks', file,
    problem: 'its hook file could not be read', fix: 'Fix or restore it, then run npx memindex@latest update.',
  }));
  const hookScript = getHookScriptAbsolutePath();
  return [...blocked, ...cannotRead, ...allHookFiles(home, env).flatMap(([id, file]) => {
    const content = dryRunAfter.get(file) ?? text(file) ?? '';
    const gone = hookScriptPaths(content).filter(script => isMemIndexScript(script) && !existsSync(script));
    if (!gone.length) return [];
    const replacement = hookScript ? join(dirname(hookScript), basename(gone[0].replace(/\\/g, '/'))) : null;
    return [{
      id, file,
      problem: 'a hook runs a MemIndex file that no longer exists',
      fix: replacement ? `In that hook, replace ${gone[0]} with ${replacement}.` : 'Point that hook at the installed MemIndex.',
    }];
  })];
}

/** Repairs one YAML or TOML tool in place. Returns whether its file changed. */
export function repairTextInPlace(id: TextId, home: string = homedir(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (!writable(textFile(id, home, env))) return false;
  try { return repairTextPathsInPlace(textFile(id, home, env), id); }
  catch (error) { if (isWriteRefused(error)) return false; throw error; }
}

/** The system refused the write (permissions or a read-only disk), as opposed to a bug. */
export const isWriteRefused = (error: unknown): boolean =>
  ['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException)?.code ?? '');

/** For doctor and tests: every tool whose MemIndex setup is out of date, its hooks included, once. */
export function detectIntegrationsNeedingRepair(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const found = findOutOfDateTools(home, env);
  return [...new Set([...found.settings, ...found.text, ...found.setup, ...found.hooks])];
}

/** The tool a hook file belongs to, for the line update prints after its hook step and for doctor. */
export function toolForHookFile(file: string): string | null {
  const path = file.replace(/\\/g, '/');
  const rules: [RegExp, string][] = [
    [/\/\.cursor\/hooks\.json$|\/Cursor\/hooks\.json$|\/etc\/cursor\/hooks\.json$/i, 'cursor'],
    [/\/windsurf\/hooks\.json$/, 'windsurf'],
    [/\/\.gemini\/config\/hooks\.json$/, 'antigravity'],
    [/\/providers\/antigravity\/[^/]+\/config\/hooks\.json$/, 't3code'],
    [/\/\.gemini\/settings\.json$/, 'gemini-cli'],
    [/\/hooks\/memindex\.json$/, path.includes('grok') ? 'grok' : 'copilot-cli'],
    [/\/devin\/config\.json$/, 'devin'],
    [/\/config\.toml$/, 'kimi'],
    [/\/muse\/(?:settings|\.memindex-install)\.json$/, 'muse'],
  ];
  return rules.find(([pattern]) => pattern.test(path))?.[1] ?? null;
}
