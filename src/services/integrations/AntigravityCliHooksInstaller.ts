
import path from 'path';
import { homedir, tmpdir } from 'os';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, lstatSync, readlinkSync, symlinkSync, unlinkSync, readdirSync, statSync, rmdirSync } from 'fs';
import { parseJsonWithBom, writeFileAtomic } from '../../shared/atomic-json.js';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { logger } from '../../utils/logger.js';
import {
  getHookScriptAbsolutePath as findWorkerServicePath,
  getBunAbsolutePath as findBunPath,
  getMcpServerAbsolutePath,
  getPluginRootAbsolutePath,
  PLUGIN_NOT_INSTALLED_HINT,
} from './install-paths.js';
import { writeMcpJsonConfig } from './McpIntegrations.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { ANTIGRAVITY_HOOK_TIMEOUT_MS } from '../../shared/host-hook-limits.js';
import { removeTree } from '../../shared/safe-remove.js';

interface AntigravityHookHandler {
  type?: 'command';
  command: string;
  timeout?: number;
}

interface AntigravityHookGroup {
  matcher: string;
  hooks: AntigravityHookHandler[];
}

interface AntigravityNamedHook {
  enabled?: boolean;
  SessionStart?: AntigravityHookHandler[];
  PostToolUse?: AntigravityHookGroup[];
  PreInvocation?: AntigravityHookHandler[];
  PostInvocation?: AntigravityHookHandler[];
  Stop?: AntigravityHookHandler[];
}

interface AntigravityHooksConfig {
  [hookName: string]: AntigravityNamedHook;
}

interface LegacyAntigravityHookEntry {
  name?: string;
  type?: string;
  command: string;
  timeout?: number;
}

interface LegacyAntigravityHookGroup {
  matcher?: string;
  hooks: LegacyAntigravityHookEntry[];
}

interface AntigravitySettingsJson {
  hooks?: Record<string, LegacyAntigravityHookGroup[]>;
  [key: string]: unknown;
}

const GEMINI_CONFIG_DIR = path.join(homedir(), '.gemini');
const GEMINI_SETTINGS_PATH = path.join(GEMINI_CONFIG_DIR, 'settings.json');
const GEMINI_HOOKS_CONFIG_PATH = path.join(GEMINI_CONFIG_DIR, 'config', 'hooks.json');
const GEMINI_MD_PATH = path.join(GEMINI_CONFIG_DIR, 'GEMINI.md');

const ANTIGRAVITY_MCP_CONFIG_PATHS = [
  path.join(GEMINI_CONFIG_DIR, 'antigravity', 'mcp_config.json'),
  path.join(GEMINI_CONFIG_DIR, 'config', 'mcp_config.json'),
];

const RULES_CONTEXT_PATH = path.join(homedir(), '.agents', 'rules', 'memindex-context.md');
// agy reads global skills from here and lists each one under / by its folder name.
const AGENTS_SKILLS_DIR = path.join(homedir(), '.agents', 'skills');
// Older installs wrote this placeholder; nothing ever replaced it, so the model read
// "no context" beside the real context the SessionStart hook injects.
const CONTEXT_PLACEHOLDER_MARKER = 'No context yet. Complete your first session';
const GENERATED_PLACEHOLDER_LINE = '*No context yet. Complete your first session and context will appear here.*';
// Names of the entries MemIndex put in ~/.agents/skills, so install, uninstall and a
// plugin update touch only those and never an owner's own entry of the same name.
// version-check.js reads the same file.
const SKILL_LINKS_MANIFEST = path.join(AGENTS_SKILLS_DIR, '.memindex-links.json');
// Skills that call the worker run ${MEMINDEX_SKILL_DIR}/../worker-request.mjs.
const SKILL_HELPER = 'worker-request.mjs';

const HOOK_NAME = 'memindex';
const HOOK_TIMEOUT_SECONDS = ANTIGRAVITY_HOOK_TIMEOUT_MS / 1000;
const ANTIGRAVITY_GROUPED_EVENTS = new Set<string>(['PostToolUse']);

// PreToolUse is never registered: agy reads a pre-tool hook's "allow" answer as
// auto-approval, and PostToolUse already records the call. Older installs of
// ours did register it, so every install drops it.
const PRE_TOOL_USE_EVENT = 'PreToolUse';

const ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT: Record<string, string> = {
  'PreInvocation': 'session-init-context',
  'SessionStart': 'context',
  'PostToolUse': 'observation',
  'PostInvocation': 'observation',
  'Stop': 'summarize',
};

function supportsSessionStart(version: string | undefined): boolean {
  // Confirmed in agy 1.2.7 (SessionStartHookResult.injectSteps); 1.2.1 lacks it.
  // Keep the fallback for intermediate releases whose support is unconfirmed.
  const match = version?.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major > 1 || (major === 1 && (minor > 2 || (minor === 2 && patch >= 7)));
}

function detectAntigravityCliVersion(): string | undefined {
  const probeHome = mkdtempSync(path.join(tmpdir(), 'memindex-agy-version-'));
  try {
    return execFileSync('agy', ['--version'], {
      encoding: 'utf8', timeout: 3000, maxBuffer: 64 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
      env: { ...process.env, HOME: probeHome, USERPROFILE: probeHome },
    }).trim();
  } catch {
    return undefined;
  } finally {
    removeTree(probeHome, tmpdir());
  }
}

function windowsPowerShellPath(): string {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? process.env.windir;
  return systemRoot
    ? `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
    : 'powershell.exe';
}

type ShortPathRunner = (
  cmd: string,
  args: string[],
  opts: { encoding: 'utf-8'; env: NodeJS.ProcessEnv; stdio: ['pipe', 'pipe', 'ignore']; windowsHide: true },
) => string;

export function windowsShortPath(
  filePath: string,
  run: ShortPathRunner = (cmd, args, opts) => execFileSync(cmd, args, opts),
): string | null {
  try {
    const shortPath = run(
      windowsPowerShellPath(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        '(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:MEMINDEX_ANTIGRAVITY_PATH).ShortPath'],
      {
        encoding: 'utf-8',
        env: { ...process.env, MEMINDEX_ANTIGRAVITY_PATH: filePath },
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      },
    ).trim();
    return shortPath || null;
  } catch (error) {
    if (error instanceof Error) {
      logger.error('WORKER', 'Failed to resolve Windows 8.3 short path', { path: filePath }, error);
    }
    return null;
  }
}

export function toSpaceFreePath(filePath: string): string {
  if (!filePath.includes(' ')) return filePath;
  if (process.platform !== 'win32') {
    console.warn(
      `  WARNING: Antigravity CLI hook path contains spaces: ${filePath}\n` +
      `  agy splits commands on spaces, so hooks may fail to launch.\n` +
      `  Move bun or the plugin to a path without spaces.`,
    );
    return filePath;
  }
  const shortPath = windowsShortPath(filePath);
  if (shortPath && !shortPath.includes(' ')) return shortPath;
  console.warn(
    `  WARNING: Antigravity CLI hook path contains spaces and 8.3 short-path\n` +
    `  resolution failed: ${filePath}\n` +
    `  agy splits commands on spaces, so hooks may fail to launch.`,
  );
  return filePath;
}

function buildHookCommand(
  bunPath: string,
  workerServicePath: string,
  antigravityEventName: string,
  hasSessionStart = true,
): string {
  const internalEvent = antigravityEventName === 'PreInvocation' && hasSessionStart
    ? 'session-init'
    : ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT[antigravityEventName];
  if (!internalEvent) {
    throw new Error(`Unknown Antigravity CLI event: ${antigravityEventName}`);
  }

  const formattedBunPath = toSpaceFreePath(bunPath).replace(/\\/g, '/');
  const formattedWorkerPath = toSpaceFreePath(workerServicePath).replace(/\\/g, '/');

  return `${formattedBunPath} ${formattedWorkerPath} hook antigravity-cli ${internalEvent}`;
}

function createHookHandler(
  bunPath: string,
  workerServicePath: string,
  antigravityEventName: string,
  hasSessionStart: boolean,
): AntigravityHookHandler {
  return {
    type: 'command',
    command: buildHookCommand(bunPath, workerServicePath, antigravityEventName, hasSessionStart),
    timeout: HOOK_TIMEOUT_SECONDS,
  };
}

export function buildAntigravityHooksConfig(
  bunPath: string,
  workerServicePath: string,
  agyVersion?: string,
): AntigravityHooksConfig {
  const namedHook: Record<string, unknown> = {};
  const hasSessionStart = supportsSessionStart(agyVersion);

  for (const event of Object.keys(ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT)) {
    if (event === 'SessionStart' && !hasSessionStart) continue;
    const handler = createHookHandler(bunPath, workerServicePath, event, hasSessionStart);
    namedHook[event] = ANTIGRAVITY_GROUPED_EVENTS.has(event)
      ? [{ matcher: '*', hooks: [handler] }]
      : [handler];
  }

  return { [HOOK_NAME]: namedHook as AntigravityNamedHook };
}

function readAntigravitySettings(): AntigravitySettingsJson {
  if (!existsSync(GEMINI_SETTINGS_PATH)) {
    return {};
  }

  const content = readFileSync(GEMINI_SETTINGS_PATH, 'utf-8');
  try {
    return parseJsonWithBom<AntigravitySettingsJson>(content);
  } catch (error) {
    if (error instanceof Error) {
      logger.error('WORKER', 'Corrupt JSON in Antigravity CLI (shared Gemini) settings', { path: GEMINI_SETTINGS_PATH }, error);
    } else {
      logger.error('WORKER', 'Corrupt JSON in Antigravity CLI (shared Gemini) settings', { path: GEMINI_SETTINGS_PATH }, new Error(String(error)));
    }
    throw new Error(`Corrupt JSON in ${GEMINI_SETTINGS_PATH}, refusing to overwrite user settings`);
  }
}

function writeAntigravitySettings(settings: AntigravitySettingsJson): void {
  mkdirSync(GEMINI_CONFIG_DIR, { recursive: true });
  writeFileAtomic(GEMINI_SETTINGS_PATH, JSON.stringify(settings, null, 2) + '\n');
}

function readAntigravityHooksConfig(): AntigravityHooksConfig {
  if (!existsSync(GEMINI_HOOKS_CONFIG_PATH)) {
    return {};
  }
  const content = readFileSync(GEMINI_HOOKS_CONFIG_PATH, 'utf-8');
  if (!content.trim()) {
    return {};
  }
  try {
    return parseJsonWithBom<AntigravityHooksConfig>(content);
  } catch (error) {
    logger.error(
      'WORKER',
      'Corrupt JSON in Antigravity CLI hooks config',
      { path: GEMINI_HOOKS_CONFIG_PATH },
      error instanceof Error ? error : new Error(String(error)),
    );
    throw new Error(`Corrupt JSON in ${GEMINI_HOOKS_CONFIG_PATH}, refusing to overwrite user hooks`);
  }
}

function writeAntigravityHooksConfig(hooksConfig: AntigravityHooksConfig): void {
  mkdirSync(path.dirname(GEMINI_HOOKS_CONFIG_PATH), { recursive: true });
  writeFileAtomic(GEMINI_HOOKS_CONFIG_PATH, JSON.stringify(hooksConfig, null, 2) + '\n');
}

function mergeNamedHook(
  existing: AntigravityNamedHook | undefined,
  incoming: AntigravityNamedHook,
): AntigravityNamedHook {
  const merged: Record<string, unknown> = { ...(existing ?? {}) };

  delete merged[PRE_TOOL_USE_EVENT];
  if (!incoming.SessionStart) delete merged.SessionStart;

  for (const event of Object.keys(ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT)) {
    const value = (incoming as Record<string, unknown>)[event];
    if (value !== undefined) {
      merged[event] = value;
    }
  }

  return merged as AntigravityNamedHook;
}

export function stripLegacyEventHooks(config: AntigravityHooksConfig): number {
  const loose = config as unknown as Record<string, unknown>;
  let removed = 0;

  for (const [eventName, value] of Object.entries(loose)) {
    if (!Array.isArray(value)) continue;

    const filteredGroups = (value as LegacyAntigravityHookGroup[])
      .map(group => {
        if (!group || !Array.isArray(group.hooks)) return group;
        const remainingHooks = group.hooks.filter(hook => hook?.name !== HOOK_NAME);
        removed += group.hooks.length - remainingHooks.length;
        return { ...group, hooks: remainingHooks };
      })
      .filter(group => !group || !Array.isArray(group.hooks) || group.hooks.length > 0);

    if (filteredGroups.length > 0) {
      loose[eventName] = filteredGroups;
    } else {
      delete loose[eventName];
    }
  }

  return removed;
}

export function mergeHooksIntoConfig(
  existingConfig: AntigravityHooksConfig,
  newHooks: AntigravityHooksConfig,
): AntigravityHooksConfig {
  const config: AntigravityHooksConfig = { ...existingConfig };

  stripLegacyEventHooks(config);

  for (const [hookName, incoming] of Object.entries(newHooks)) {
    config[hookName] = mergeNamedHook(config[hookName], incoming);
  }

  return config;
}

function seedEmptyMcpConfigFile(mcpConfigPath: string): void {
  if (existsSync(mcpConfigPath) && readFileSync(mcpConfigPath, 'utf-8').trim() === '') {
    writeFileAtomic(mcpConfigPath, '{}\n');
  }
}

function registerAntigravityMcp(): void {
  const mcpServerPath = getMcpServerAbsolutePath();
  if (!mcpServerPath) {
    console.error('Could not find MCP server script');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/memindex/plugin/scripts/mcp-server.cjs');
    console.error(PLUGIN_NOT_INSTALLED_HINT);
    throw new Error('MCP server script not found');
  }

  for (const mcpConfigPath of ANTIGRAVITY_MCP_CONFIG_PATHS) {
    seedEmptyMcpConfigFile(mcpConfigPath);
    writeMcpJsonConfig(mcpConfigPath, mcpServerPath);
    console.log(`  MCP config written to: ${mcpConfigPath}`);
  }
}

const PLACEHOLDER_BLOCK = /\n?<(memindex|agent-mem)-context>[\s\S]*?<\/\1-context>\n?/g;

// The exact block older installs wrote: the heading and the one placeholder line,
// nothing else. A block the owner has added to is left whole.
function isGeneratedPlaceholder(block: string): boolean {
  const inner = block.trim().replace(/^<(memindex|agent-mem)-context>/, '').replace(/<\/(memindex|agent-mem)-context>$/, '');
  const lines = inner.split('\n').map(line => line.trim()).filter(line => line !== '');
  return lines.length === 2
    && lines[0] === '# Memory Context from Past Sessions'
    && lines[1] === GENERATED_PLACEHOLDER_LINE;
}

// Remove only placeholder blocks; keep anything the owner wrote around them.
function stripPlaceholderBlocks(filePath: string, deleteWhenEmpty: boolean): boolean {
  if (!existsSync(filePath)) return false;
  const content = readFileSync(filePath, 'utf-8');
  const remaining = content.replace(PLACEHOLDER_BLOCK, block => isGeneratedPlaceholder(block) ? '\n' : block);
  if (remaining === content) return false;
  if (deleteWhenEmpty && remaining.trim() === '') unlinkSync(filePath);
  else writeFileAtomic(filePath, remaining.replace(/^\n+/, ''));
  return true;
}

function removeStalePlaceholderContext(): void {
  if (stripPlaceholderBlocks(GEMINI_MD_PATH, false)) {
    console.log(`  Removed the empty context placeholder from ${GEMINI_MD_PATH}`);
  }
  if (stripPlaceholderBlocks(RULES_CONTEXT_PATH, true)) {
    console.log(`  Removed the empty context placeholder from ${RULES_CONTEXT_PATH}`);
  }
}

function pluginSkillsDir(): string | null {
  const root = getPluginRootAbsolutePath();
  const dir = root ? path.join(root, 'skills') : null;
  return dir && existsSync(dir) ? dir : null;
}

// The manifest records what MemIndex placed: the link target, or for a copied file a
// sha256 of its content. An entry is removed or replaced only while it still matches
// that record, so an owner's replacement is never touched. While an entry is being
// replaced, `pending` keeps its previous identity, so an interrupted replacement is
// still recognised as MemIndex's by the next install, refresh or uninstall.
// version-check.js reads and writes the same file.
type SkillLinkRecords = Record<string, string>;
interface SkillLinksManifest { entries: SkillLinkRecords; pending: SkillLinkRecords }

// A manifest key must be one plain entry name inside the skills folder.
function isSkillEntryName(name: string): boolean {
  return name.length > 0 && name !== '.' && name !== '..' && !/[\\/]/.test(name) && path.basename(name) === name;
}

function pickRecords(value: unknown): SkillLinkRecords {
  const records: SkillLinkRecords = {};
  if (value && typeof value === 'object') {
    for (const [name, identity] of Object.entries(value as Record<string, unknown>)) {
      if (typeof identity === 'string' && isSkillEntryName(name)) records[name] = identity;
    }
  }
  return records;
}

// null when a manifest exists but cannot be read: callers must then leave it and
// every entry alone rather than treat the install as empty.
function readSkillLinksManifest(): SkillLinksManifest | null {
  if (!existsSync(SKILL_LINKS_MANIFEST)) return { entries: {}, pending: {} };
  try {
    const manifest = JSON.parse(readFileSync(SKILL_LINKS_MANIFEST, 'utf-8'));
    if (!manifest || typeof manifest !== 'object' || typeof manifest.entries !== 'object') return null;
    return { entries: pickRecords(manifest.entries), pending: pickRecords(manifest.pending) };
  } catch {
    return null;
  }
}

// Re-read the manifest and apply only this run's changes to the named entries.
// Returns false (and writes nothing) when the file on disk cannot be read.
// The installer and version-check.js both update the manifest; a lock folder beside it
// makes each read-change-write happen one at a time. A lock older than 30 seconds is
// left over from a crashed run and is cleared.
const SKILL_LINKS_LOCK = `${SKILL_LINKS_MANIFEST}.lock`;

function withSkillLinksLock<T>(work: () => T): T {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      mkdirSync(SKILL_LINKS_LOCK);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(SKILL_LINKS_LOCK).mtimeMs > 30_000) { rmdirSync(SKILL_LINKS_LOCK); continue; }
      } catch { continue; }
      if (Date.now() > deadline) throw new Error(`${SKILL_LINKS_LOCK} is held by another MemIndex run`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    return work();
  } finally {
    try { rmdirSync(SKILL_LINKS_LOCK); } catch {}
  }
}

function commitSkillLinks(
  names: string[],
  apply: (onDisk: SkillLinksManifest, name: string) => void,
): boolean {
  return withSkillLinksLock(() => {
    const onDisk = readSkillLinksManifest();
    if (!onDisk) return false;
    for (const name of names) apply(onDisk, name);
    writeSkillLinksManifest(onDisk);
    return true;
  });
}

function setSkillLink(name: string, entry: string | undefined, pending: string | undefined): void {
  const ok = commitSkillLinks([name], (onDisk) => {
    if (entry === undefined) delete onDisk.entries[name]; else onDisk.entries[name] = entry;
    if (pending === undefined) delete onDisk.pending[name]; else onDisk.pending[name] = pending;
  });
  if (!ok) throw new Error(`${SKILL_LINKS_MANIFEST} became unreadable during the change`);
}

function writeSkillLinksManifest(manifest: SkillLinksManifest): void {
  const sorted = (records: SkillLinkRecords) =>
    Object.fromEntries(Object.keys(records).sort().map(name => [name, records[name]]));
  if (Object.keys(manifest.entries).length === 0 && Object.keys(manifest.pending).length === 0) {
    if (existsSync(SKILL_LINKS_MANIFEST)) unlinkSync(SKILL_LINKS_MANIFEST);
    return;
  }
  const body: Record<string, SkillLinkRecords> = { entries: sorted(manifest.entries) };
  if (Object.keys(manifest.pending).length > 0) body.pending = sorted(manifest.pending);
  writeFileAtomic(SKILL_LINKS_MANIFEST, JSON.stringify(body, null, 2) + '\n');
}

function contentIdentity(filePath: string): string {
  return 'sha256:' + createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

// What is at entryPath now, in the manifest's terms; null when nothing is there.
function currentIdentity(entryPath: string): string | null {
  try {
    const stat = lstatSync(entryPath);
    if (stat.isSymbolicLink()) return path.resolve(path.dirname(entryPath), readlinkSync(entryPath));
    if (stat.isFile()) return contentIdentity(entryPath);
    return 'other';
  } catch {
    return null;
  }
}

function isRecorded(manifest: SkillLinksManifest, name: string, identity: string): boolean {
  return manifest.entries[name] === identity || manifest.pending[name] === identity;
}

// Windows needs admin rights or Developer Mode for a symlink; a junction (folders)
// or a staged copy (the one helper file) needs neither.
function expectedIdentity(source: string, isDirectory: boolean): string {
  return process.platform === 'win32' && !isDirectory ? contentIdentity(source) : path.resolve(source);
}

function placeEntry(source: string, entryPath: string, isDirectory: boolean): void {
  if (process.platform === 'win32') {
    if (isDirectory) symlinkSync(source, entryPath, 'junction');
    else writeFileAtomic(entryPath, readFileSync(source, 'utf-8'));
    return;
  }
  symlinkSync(source, entryPath, isDirectory ? 'dir' : 'file');
}

function linkMemIndexSkills(): void {
  const skillsDir = pluginSkillsDir();
  if (!skillsDir) {
    console.log('  MemIndex skills folder not found; no / commands added.');
    return;
  }
  mkdirSync(AGENTS_SKILLS_DIR, { recursive: true });
  const manifest = readSkillLinksManifest();
  if (!manifest) {
    console.log(`  Skill links not changed: ${SKILL_LINKS_MANIFEST} cannot be read. Fix or remove it, then run install again.`);
    return;
  }
  let linked = 0;
  const names = readdirSync(skillsDir)
    .filter(name => existsSync(path.join(skillsDir, name, 'SKILL.md')) || name === SKILL_HELPER);
  for (const name of names) {
    const source = path.join(skillsDir, name);
    const entryPath = path.join(AGENTS_SKILLS_DIR, name);
    const isDirectory = name !== SKILL_HELPER;
    const target = expectedIdentity(source, isDirectory);
    const current = currentIdentity(entryPath);
    if (current !== null && current !== target && !isRecorded(manifest, name, current)) {
      if (manifest.entries[name] !== undefined || manifest.pending[name] !== undefined) {
        setSkillLink(name, undefined, undefined);
      }
      console.log(`  Left ${entryPath} alone: MemIndex did not create it.`);
      continue;
    }
    if (current !== target) {
      // Record the new entry (and the one it replaces) before touching the folder.
      setSkillLink(name, target, current ?? undefined);
      if (current !== null) unlinkSync(entryPath);
      placeEntry(source, entryPath, isDirectory);
    }
    setSkillLink(name, target, undefined);
    if (isDirectory) linked += 1;
  }
  console.log(`  Linked ${linked} MemIndex skill(s) into ${AGENTS_SKILLS_DIR} (they appear under /)`);
}

// Returns the number of skill links removed, or null when the manifest cannot be read
// (then nothing is removed and the manifest is kept for the owner to fix).
function unlinkMemIndexSkills(): number | null {
  const manifest = readSkillLinksManifest();
  if (!manifest) return null;
  let removed = 0;
  const names = [...new Set([...Object.keys(manifest.entries), ...Object.keys(manifest.pending)])];
  for (const name of names) {
    const entryPath = path.join(AGENTS_SKILLS_DIR, name);
    const current = currentIdentity(entryPath);
    if (current === null || !isRecorded(manifest, name, current)) continue;
    unlinkSync(entryPath);
    if (name !== SKILL_HELPER) removed += 1;
  }
  // Nothing recorded: touch nothing, and never create the skills folder.
  if (names.length === 0) return removed;
  // Forget only what this run looked at; an entry another writer added meanwhile stays.
  if (!commitSkillLinks(names, (onDisk, name) => { delete onDisk.entries[name]; delete onDisk.pending[name]; })) {
    return null;
  }
  return removed;
}

function countMemIndexSkillLinks(): number {
  const manifest = readSkillLinksManifest();
  if (!manifest) return 0;
  return Object.keys(manifest.entries)
    .filter(name => {
      if (name === SKILL_HELPER) return false;
      const current = currentIdentity(path.join(AGENTS_SKILLS_DIR, name));
      return current !== null && isRecorded(manifest, name, current);
    })
    .length;
}

export async function installAntigravityCliHooks(): Promise<number> {
  console.log('\nInstalling MemIndex Antigravity CLI hooks + MCP...\n');

  const workerServicePath = findWorkerServicePath();
  if (!workerServicePath) {
    console.error('Could not find hook-runner.cjs');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/memindex/plugin/scripts/hook-runner.cjs');
    console.error(PLUGIN_NOT_INSTALLED_HINT);
    return 1;
  }

  const bunPath = findBunPath();
  console.log(`  Using Bun runtime: ${bunPath}`);
  console.log(`  Worker service: ${workerServicePath}`);

  try {
    const agyVersion = detectAntigravityCliVersion();
    const hooksConfig = buildAntigravityHooksConfig(bunPath, workerServicePath, agyVersion);
    if (!supportsSessionStart(agyVersion)) {
      console.log('  Context will be injected before each model call; update Antigravity CLI to inject once per session.');
    }

    const existingHooks = readAntigravityHooksConfig();
    const mergedHooks = mergeHooksIntoConfig(existingHooks, hooksConfig);

    writeAntigravityHooksAndSetupContext(mergedHooks);
    registerAntigravityMcp();
    removeStalePlaceholderContext();
    linkMemIndexSkills();

    console.log(`
Installation complete!

Hooks installed to:    ${GEMINI_HOOKS_CONFIG_PATH}
MCP config installed to:
  ${ANTIGRAVITY_MCP_CONFIG_PATHS.join('\n  ')}
Using unified CLI: bun hook-runner.cjs hook antigravity-cli <event>

Next steps:
  1. Start memindex worker: memindex start
  2. Restart Antigravity CLI (agy) to load the hooks
  3. Memory will be captured automatically during sessions

Context Injection:
  Each new session starts with memory from past sessions, injected by the SessionStart
  hook (before each model call on Antigravity CLI older than 1.2.7). Antigravity shows
  no line for it on screen. MemIndex commands are listed under /.
`);

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }
}

function writeAntigravityHooksAndSetupContext(mergedHooks: AntigravityHooksConfig): void {
  writeAntigravityHooksConfig(mergedHooks);
  console.log(`  Merged hooks into ${GEMINI_HOOKS_CONFIG_PATH}`);

  const eventNames = describeAntigravityHooks(mergedHooks).installedEvents;
  console.log(`  Registered ${eventNames.length} hook events:`);
  for (const event of eventNames) {
    const internalEvent = ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT[event];
    console.log(`    ${event} → ${internalEvent}`);
  }
}

function readMcpConfigTolerantly(mcpConfigPath: string): Record<string, any> {
  if (!existsSync(mcpConfigPath)) return {};
  if (readFileSync(mcpConfigPath, 'utf-8').trim() === '') return {};
  return readJsonSafe<Record<string, any>>(mcpConfigPath, {});
}

function removeMemIndexFromMcpConfig(mcpConfigPath: string): boolean {
  if (!existsSync(mcpConfigPath)) return false;

  const config = readMcpConfigTolerantly(mcpConfigPath);
  if (!config.mcpServers || !('memindex' in config.mcpServers)) {
    return false;
  }

  delete config.mcpServers['memindex'];
  writeFileAtomic(mcpConfigPath, JSON.stringify(config, null, 2) + '\n');
  return true;
}

function removeContextTagBlock(filePath: string): boolean {
  if (!existsSync(filePath)) return false;

  let content = readFileSync(filePath, 'utf-8');
  const contextRegex = /\n?<(memindex|agent-mem)-context>[\s\S]*?<\/\1-context>\n?/;
  if (!contextRegex.test(content)) return false;

  content = content.replace(contextRegex, '');
  writeFileAtomic(filePath, content);
  return true;
}

export function uninstallAntigravityCliHooks(): number {
  console.log('\nUninstalling MemIndex Antigravity CLI hooks + MCP...\n');

  try {
    removeAntigravityHooksFromHooksConfig();

    if (existsSync(GEMINI_SETTINGS_PATH)) {
      removeAntigravityHooksFromSettings();
    }

    for (const mcpConfigPath of ANTIGRAVITY_MCP_CONFIG_PATHS) {
      const removed = removeMemIndexFromMcpConfig(mcpConfigPath);
      if (removed) {
        console.log(`  Removed memindex entry from ${mcpConfigPath}`);
      }
    }

    if (removeContextTagBlock(RULES_CONTEXT_PATH)) {
      console.log(`  Removed context section from ${RULES_CONTEXT_PATH}`);
    }

    const unlinked = unlinkMemIndexSkills();
    if (unlinked === null) {
      console.error(`  MemIndex skill links not removed: ${SKILL_LINKS_MANIFEST} cannot be read. Fix it, then run uninstall again.`);
      return 1;
    }
    if (unlinked > 0) {
      console.log(`  Removed ${unlinked} MemIndex skill link(s) from ${AGENTS_SKILLS_DIR}`);
    }

    console.log('\nUninstallation complete!\n');
    console.log('Restart Antigravity CLI (agy) to apply changes.');
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nUninstallation failed: ${message}`);
    return 1;
  }
}

function removeAntigravityHooksFromHooksConfig(): void {
  if (!existsSync(GEMINI_HOOKS_CONFIG_PATH)) {
    console.log('  No Antigravity CLI hooks.json found — nothing to uninstall.');
    return;
  }

  let config: AntigravityHooksConfig;
  try {
    config = readAntigravityHooksConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  Skipping hooks.json cleanup: ${message}`);
    return;
  }

  const { config: cleanedConfig, removed: removedCount } = removeMemIndexHooks(config);

  writeAntigravityHooksConfig(cleanedConfig);
  console.log(`  Removed ${removedCount} memindex hook(s) from ${GEMINI_HOOKS_CONFIG_PATH}`);

  if (removeContextTagBlock(GEMINI_MD_PATH)) {
    console.log(`  Removed context section from ${GEMINI_MD_PATH}`);
  }
}

function removeAntigravityHooksFromSettings(): void {
  const settings = readAntigravitySettings();
  if (!settings.hooks) {
    return;
  }

  let removedCount = 0;

  for (const [eventName, groups] of Object.entries(settings.hooks)) {
    const filteredGroups = groups
      .map(group => {
        const remainingHooks = group.hooks.filter(hook => hook.name !== HOOK_NAME);
        removedCount += group.hooks.length - remainingHooks.length;
        return { ...group, hooks: remainingHooks };
      })
      .filter(group => group.hooks.length > 0);

    if (filteredGroups.length > 0) {
      settings.hooks[eventName] = filteredGroups;
    } else {
      delete settings.hooks[eventName];
    }
  }

  if (Object.keys(settings.hooks).length === 0) {
    delete settings.hooks;
  }

  writeAntigravitySettings(settings);
  console.log(`  Removed ${removedCount} memindex hook(s) from ${GEMINI_SETTINGS_PATH}`);

  if (removeContextTagBlock(GEMINI_MD_PATH)) {
    console.log(`  Removed context section from ${GEMINI_MD_PATH}`);
  }
}

function countNamedHookHandlers(namedHook: AntigravityNamedHook): number {
  let count = 0;

  for (const value of Object.values(namedHook as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue;

    for (const item of value) {
      const grouped = item as AntigravityHookGroup;
      if (grouped && Array.isArray(grouped.hooks)) {
        count += grouped.hooks.length;
      } else {
        count += 1;
      }
    }
  }

  return count;
}

export function removeMemIndexHooks(
  config: AntigravityHooksConfig,
): { config: AntigravityHooksConfig; removed: number } {
  const result: AntigravityHooksConfig = { ...config };
  let removed = 0;

  const namedHook = result[HOOK_NAME];
  if (namedHook && typeof namedHook === 'object' && !Array.isArray(namedHook)) {
    removed += countNamedHookHandlers(namedHook);
    delete result[HOOK_NAME];
  }

  removed += stripLegacyEventHooks(result);

  return { config: result, removed };
}

export function describeAntigravityHooks(
  config: AntigravityHooksConfig,
): { installedEvents: string[]; legacyHandlerCount: number } {
  const installedEvents: string[] = [];
  const namedHook = config[HOOK_NAME];
  if (namedHook && typeof namedHook === 'object' && !Array.isArray(namedHook)) {
    for (const event of Object.keys(ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT)) {
      const value = (namedHook as Record<string, unknown>)[event];
      if (Array.isArray(value) && value.length > 0) {
        installedEvents.push(event);
      }
    }
  }

  const legacyHandlerCount = stripLegacyEventHooks({ ...config });
  return { installedEvents, legacyHandlerCount };
}

export function checkAntigravityCliHooksStatus(): number {
  console.log('\nMemIndex Antigravity CLI Status\n');

  if (!existsSync(GEMINI_HOOKS_CONFIG_PATH)) {
    console.log('Antigravity CLI hooks.json: Not found');
    console.log(`  Expected at: ${GEMINI_HOOKS_CONFIG_PATH}\n`);
    console.log('No hooks installed. Run: memindex install --ide antigravity\n');
    return 0;
  }

  let hooksConfig: AntigravityHooksConfig;
  try {
    hooksConfig = readAntigravityHooksConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('WORKER', 'Failed to read Antigravity CLI hooks config', { path: GEMINI_HOOKS_CONFIG_PATH }, error instanceof Error ? error : new Error(String(error)));
    console.log(`Antigravity CLI hooks.json: ${message}\n`);
    return 0;
  }

  const { installedEvents, legacyHandlerCount } = describeAntigravityHooks(hooksConfig);

  if (installedEvents.length === 0) {
    console.log('Hooks: Not installed');
    console.log('Run: memindex install --ide antigravity\n');
  } else {
    console.log(`Hooks config: ${GEMINI_HOOKS_CONFIG_PATH}`);
    console.log(`Mode: Unified CLI (bun hook-runner.cjs hook antigravity-cli)`);
    console.log(`Events: ${installedEvents.length} installed`);
    for (const event of installedEvents) {
      const internalEvent = ANTIGRAVITY_EVENT_TO_INTERNAL_EVENT[event] ?? 'unknown';
      console.log(`  ${event} → ${internalEvent}`);
    }
  }

  if (legacyHandlerCount > 0) {
    console.log(`Legacy hooks: ${legacyHandlerCount} pre-#4196 event-keyed memindex hook(s) found. Re-run install to migrate them.\n`);
  }

  console.log(installedEvents.includes('SessionStart')
    ? 'Context: injected at session start by the SessionStart hook'
    : installedEvents.includes('PreInvocation')
      ? 'Context: injected before each model call (this agy has no SessionStart hook)'
      : 'Context: not reaching sessions (no MemIndex context hook installed)');
  console.log(`Commands: ${countMemIndexSkillLinks()} MemIndex skill(s) linked in ${AGENTS_SKILLS_DIR}`);

  console.log('');
  for (const mcpConfigPath of ANTIGRAVITY_MCP_CONFIG_PATHS) {
    if (!existsSync(mcpConfigPath)) {
      console.log(`MCP config (${mcpConfigPath}): Not found`);
      continue;
    }
    const config = readMcpConfigTolerantly(mcpConfigPath);
    const hasEntry = Boolean(config.mcpServers?.['memindex']);
    console.log(`MCP config (${mcpConfigPath}): ${hasEntry ? 'memindex registered' : 'found, but no memindex entry'}`);
  }

  console.log('');
  return 0;
}

export async function handleAntigravityCliCommand(subcommand: string, _args: string[]): Promise<number> {
  switch (subcommand) {
    case 'install':
      return installAntigravityCliHooks();

    case 'uninstall':
      return uninstallAntigravityCliHooks();

    case 'status':
      return checkAntigravityCliHooksStatus();

    default:
      console.log(`
MemIndex Antigravity CLI Integration

Usage: memindex antigravity-cli <command>

Commands:
  install             Install hooks into ~/.gemini/config/hooks.json + MCP config
  uninstall           Remove memindex hooks/MCP entries (preserves other config)
  status              Check installation status

Examples:
  memindex antigravity-cli install     # Install hooks + MCP
  memindex antigravity-cli status      # Check if installed
  memindex antigravity-cli uninstall   # Remove hooks + MCP

For more info: https://memindex.ai
      `);
      return 0;
  }
}
