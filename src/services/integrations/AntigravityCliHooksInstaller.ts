
import path from 'path';
import { homedir, tmpdir } from 'os';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, readdirSync, lstatSync, readlinkSync, symlinkSync, unlinkSync } from 'fs';
import { parseJsonWithBom, writeFileAtomic } from '../../shared/atomic-json.js';
import { execSync, execFileSync } from 'child_process';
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
  try {
    const shortPath = execSync(
      `for %I in ("${filePath}") do @echo %~sI`,
      { shell: 'cmd.exe', encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] },
    ).trim();
    if (shortPath && !shortPath.includes(' ')) return shortPath;
  } catch (error) {
    if (error instanceof Error) {
      logger.error('WORKER', 'Failed to resolve Windows 8.3 short path', { path: filePath }, error);
    }
  }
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

function removeStalePlaceholderContext(): void {
  if (existsSync(GEMINI_MD_PATH)) {
    const content = readFileSync(GEMINI_MD_PATH, 'utf-8');
    const block = /\n?<(memindex|agent-mem)-context>[\s\S]*?<\/\1-context>\n?/;
    const match = content.match(block);
    if (match && match[0].includes(CONTEXT_PLACEHOLDER_MARKER)) {
      writeFileAtomic(GEMINI_MD_PATH, content.replace(block, ''));
      console.log(`  Removed the empty context placeholder from ${GEMINI_MD_PATH}`);
    }
  }
  if (existsSync(RULES_CONTEXT_PATH) && readFileSync(RULES_CONTEXT_PATH, 'utf-8').includes(CONTEXT_PLACEHOLDER_MARKER)) {
    unlinkSync(RULES_CONTEXT_PATH);
    console.log(`  Removed the empty context placeholder ${RULES_CONTEXT_PATH}`);
  }
}

function pluginSkillsDir(): string | null {
  const root = getPluginRootAbsolutePath();
  const dir = root ? path.join(root, 'skills') : null;
  return dir && existsSync(dir) ? dir : null;
}

// A link we made points at a skill folder inside a MemIndex plugin.
function isMemIndexSkillLink(linkPath: string): boolean {
  try {
    if (!lstatSync(linkPath).isSymbolicLink()) return false;
    const target = readlinkSync(linkPath);
    return path.basename(path.dirname(target)) === 'skills'
      && target.split(path.sep).includes('memindex');
  } catch {
    return false;
  }
}

function linkMemIndexSkills(): void {
  const skillsDir = pluginSkillsDir();
  if (!skillsDir) {
    console.log('  MemIndex skills folder not found; no / commands added.');
    return;
  }
  mkdirSync(AGENTS_SKILLS_DIR, { recursive: true });
  let linked = 0;
  for (const name of readdirSync(skillsDir)) {
    const source = path.join(skillsDir, name);
    if (!existsSync(path.join(source, 'SKILL.md'))) continue;
    const linkPath = path.join(AGENTS_SKILLS_DIR, name);
    let present = false;
    try { lstatSync(linkPath); present = true; } catch { present = false; }
    if (present) {
      if (!isMemIndexSkillLink(linkPath)) {
        console.log(`  Left ${linkPath} alone: it is not a MemIndex link.`);
        continue;
      }
      unlinkSync(linkPath);
    }
    symlinkSync(source, linkPath, 'dir');
    linked += 1;
  }
  console.log(`  Linked ${linked} MemIndex skill(s) into ${AGENTS_SKILLS_DIR} (they appear under /)`);
}

function unlinkMemIndexSkills(): number {
  if (!existsSync(AGENTS_SKILLS_DIR)) return 0;
  let removed = 0;
  for (const name of readdirSync(AGENTS_SKILLS_DIR)) {
    const linkPath = path.join(AGENTS_SKILLS_DIR, name);
    if (isMemIndexSkillLink(linkPath)) {
      unlinkSync(linkPath);
      removed += 1;
    }
  }
  return removed;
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
  hook, and shows one MemIndex line on screen. MemIndex commands are listed under /.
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
    : 'Context: injected before each model call (this agy has no SessionStart hook)');
  const skillLinks = existsSync(AGENTS_SKILLS_DIR)
    ? readdirSync(AGENTS_SKILLS_DIR).filter(name => isMemIndexSkillLink(path.join(AGENTS_SKILLS_DIR, name))).length
    : 0;
  console.log(`Commands: ${skillLinks} MemIndex skill(s) linked in ${AGENTS_SKILLS_DIR}`);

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
