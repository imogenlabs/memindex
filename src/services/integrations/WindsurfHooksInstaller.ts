import { isMemIndexSourcePath } from '../../utils/repository-context-guard.js';

import path from 'path';
import { homedir } from 'os';
import { existsSync, readFileSync, unlinkSync, mkdirSync } from 'fs';
import { logger } from '../../utils/logger.js';
import { getProjectContext } from '../../utils/project-name.js';
import { formatHostForUrl, getWorkerHost, getWorkerPort } from '../../shared/worker-utils.js';
import { parseJsonWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { toBmpSafe } from '../../utils/bmp-safe.js';
import { verifiedWorkerAuth, WorkerIdentityError } from '../../shared/worker-auth.js';
import { DATA_DIR } from '../../shared/paths.js';
import { getBunAbsolutePath as findBunPath, getHookScriptAbsolutePath as findWorkerServicePath } from './install-paths.js';
import { writeContextFileSafely } from '../../utils/safe-context-file.js';

interface WindsurfHookEntry {
  command: string;
  show_output: boolean;
  working_directory?: string;
}

interface WindsurfHooksJson {
  hooks: {
    [eventName: string]: WindsurfHookEntry[];
  };
}

interface WindsurfProjectRegistry {
  [workspacePath: string]: {
    installedAt: string;
  };
}

const WINDSURF_HOOKS_DIR = path.join(homedir(), '.codeium', 'windsurf');
const WINDSURF_HOOKS_JSON_PATH = path.join(WINDSURF_HOOKS_DIR, 'hooks.json');

const WINDSURF_CONTEXT_CHAR_LIMIT = 6000;

/** Kept inside the cap, so a truncated file is still at most WINDSURF_CONTEXT_CHAR_LIMIT characters. */
const WINDSURF_TRUNCATION_NOTE = '\n\n*[Truncated — use MCP search for full history]*\n';

const WINDSURF_REGISTRY_FILE = path.join(DATA_DIR, 'windsurf-projects.json');

const WINDSURF_HOOK_EVENTS = [
  'pre_user_prompt',
  'post_write_code',
  'post_run_command',
  'post_mcp_tool_use',
  'post_cascade_response',
] as const;

export function readWindsurfRegistry(): WindsurfProjectRegistry {
  try {
    if (!existsSync(WINDSURF_REGISTRY_FILE)) return {};
    return JSON.parse(readFileSync(WINDSURF_REGISTRY_FILE, 'utf-8'));
  } catch (error) {
    if (error instanceof Error) {
      logger.error('WORKER', 'Failed to read registry, using empty', { file: WINDSURF_REGISTRY_FILE }, error);
    } else {
      logger.error('WORKER', 'Failed to read registry, using empty', { file: WINDSURF_REGISTRY_FILE }, new Error(String(error)));
    }
    return {};
  }
}

export function writeWindsurfRegistry(registry: WindsurfProjectRegistry): void {
  const dir = path.dirname(WINDSURF_REGISTRY_FILE);
  mkdirSync(dir, { recursive: true });
  writeJsonFileAtomic(WINDSURF_REGISTRY_FILE, registry);
}

export function registerWindsurfProject(workspacePath: string): void {
  const registry = readWindsurfRegistry();
  registry[workspacePath] = {
    installedAt: new Date().toISOString(),
  };
  writeWindsurfRegistry(registry);
  logger.info('WINDSURF', 'Registered project for auto-context updates', { workspacePath });
}

export function unregisterWindsurfProject(workspacePath: string): void {
  const registry = readWindsurfRegistry();
  if (registry[workspacePath]) {
    delete registry[workspacePath];
    writeWindsurfRegistry(registry);
    logger.info('WINDSURF', 'Unregistered project', { workspacePath });
  }
}

export function writeWindsurfContextFile(workspacePath: string, context: string): void {
  if (isMemIndexSourcePath(workspacePath)) return;
  const rulesDir = path.join(workspacePath, '.windsurf', 'rules');
  const rulesFile = path.join(rulesDir, 'memindex-context.md');
  let content = `# Memory Context from Past Sessions

The following context is from memindex, a persistent memory system that tracks your coding sessions.

${toBmpSafe(context)}

---
*Auto-updated by memindex after each session. Use MCP search tools for detailed queries.*
`;

  if (content.length > WINDSURF_CONTEXT_CHAR_LIMIT) {
    const room = WINDSURF_CONTEXT_CHAR_LIMIT - WINDSURF_TRUNCATION_NOTE.length;
    content = retainTextHeadTail(content, room, 0).head + WINDSURF_TRUNCATION_NOTE;
  }

  writeContextFileSafely(rulesFile, content, workspacePath);
}

function isMemIndexHookCommand(command: string): boolean {
  return /(?:worker-service|hook-runner)\.cjs/.test(command) && command.includes('hook windsurf ');
}

function buildHookCommand(bunPath: string, workerServicePath: string, eventName: string): string {
  const eventToCommand: Record<string, string> = {
    'pre_user_prompt': 'session-init',
    'post_write_code': 'file-edit',
    'post_run_command': 'observation',
    'post_mcp_tool_use': 'observation',
    'post_cascade_response': 'observation',
  };

  const hookCommand = eventToCommand[eventName] ?? 'observation';

  const callOperator = process.platform === 'win32' ? '& ' : '';
  return `${callOperator}"${bunPath}" "${workerServicePath}" hook windsurf ${hookCommand}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * hooks.json belongs to the user and other tools write to it, so a shape the
 * merge cannot read is refused instead of rewritten.
 */
function assertMergeableHooksJson(parsed: unknown): asserts parsed is WindsurfHooksJson {
  if (!isPlainObject(parsed)) throw new Error('top-level value is not an object');
  if (parsed.hooks === undefined || parsed.hooks === null) return;
  if (!isPlainObject(parsed.hooks)) throw new Error('"hooks" is not an object');
  for (const eventName of WINDSURF_HOOK_EVENTS) {
    const entries = parsed.hooks[eventName];
    if (entries !== undefined && !Array.isArray(entries)) {
      throw new Error(`"hooks.${eventName}" is not an array`);
    }
  }
}

function mergeAndWriteHooksJson(
  bunPath: string,
  workerServicePath: string,
): void {
  mkdirSync(WINDSURF_HOOKS_DIR, { recursive: true });

  let existingConfig: WindsurfHooksJson = { hooks: {} };
  if (existsSync(WINDSURF_HOOKS_JSON_PATH)) {
    try {
      existingConfig = parseJsonWithBom<WindsurfHooksJson>(readFileSync(WINDSURF_HOOKS_JSON_PATH, 'utf-8'));
      assertMergeableHooksJson(existingConfig);
      if (!existingConfig.hooks) {
        existingConfig.hooks = {};
      }
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      logger.error('WORKER', 'Corrupt hooks.json, refusing to overwrite', { path: WINDSURF_HOOKS_JSON_PATH }, cause);
      throw new Error(`Corrupt hooks.json at ${WINDSURF_HOOKS_JSON_PATH}, refusing to overwrite (${cause.message})`);
    }
  }

  mergeWindsurfHooks(existingConfig, bunPath, workerServicePath);
  writeJsonFileAtomic(WINDSURF_HOOKS_JSON_PATH, existingConfig);
}

export function mergeWindsurfHooks(
  existingConfig: WindsurfHooksJson,
  bunPath: string,
  hookScriptPath: string,
): void {
  for (const eventName of WINDSURF_HOOK_EVENTS) {
    const command = buildHookCommand(bunPath, hookScriptPath, eventName);

    const hookEntry: WindsurfHookEntry = {
      command,
      show_output: false,
    };

    const existingHooks = (existingConfig.hooks[eventName] ?? []).filter(
      (hook) => !isMemIndexHookCommand(hook.command)
    );

    existingConfig.hooks[eventName] = [...existingHooks, hookEntry];
  }
}

export async function installWindsurfHooks(): Promise<number> {
  console.log('\nInstalling MemIndex Windsurf hooks (user level)...\n');

  const workerServicePath = findWorkerServicePath();
  if (!workerServicePath) {
    console.error('Could not find hook-runner.cjs');
    console.error('   Expected at: ~/.claude/plugins/marketplaces/memindex/plugin/scripts/hook-runner.cjs');
    return 1;
  }

  const bunPath = findBunPath();
  if (!bunPath) {
    console.error('Could not find Bun runtime');
    console.error('   Install Bun: curl -fsSL https://bun.sh/install | bash');
    return 1;
  }

  console.log(`  Using Bun runtime: ${bunPath}`);
  console.log(`  Worker service: ${workerServicePath}`);

  const workspaceRoot = process.cwd();

  try {
    await writeWindsurfHooksAndSetupContext(bunPath, workerServicePath, workspaceRoot);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nInstallation failed: ${message}`);
    return 1;
  }
}

async function writeWindsurfHooksAndSetupContext(
  bunPath: string,
  workerServicePath: string,
  workspaceRoot: string,
): Promise<void> {
  mergeAndWriteHooksJson(bunPath, workerServicePath);
  console.log(`  Created/merged hooks.json`);

  await setupWindsurfProjectContext(workspaceRoot);

  console.log(`
Installation complete!

Hooks installed to: ${WINDSURF_HOOKS_JSON_PATH}
Using unified CLI: bun hook-runner.cjs hook windsurf <command>

Events registered:
  - pre_user_prompt      (session init + context injection)
  - post_write_code      (code generation observation)
  - post_run_command     (command execution observation)
  - post_mcp_tool_use    (MCP tool results)
  - post_cascade_response (full AI response)

Next steps:
  1. Start memindex worker: memindex start
  2. Restart Windsurf to load the hooks
  3. Context is injected via .windsurf/rules/memindex-context.md (workspace-level)
`);
}

async function setupWindsurfProjectContext(workspaceRoot: string): Promise<void> {
  const port = getWorkerPort();
  const projectName = getProjectContext(workspaceRoot).primary;
  let contextGenerated = false;

  console.log(`  Generating initial context...`);

  try {
    contextGenerated = await fetchWindsurfContextFromWorker(port, projectName, workspaceRoot);
  } catch (error) {
    if (error instanceof WorkerIdentityError) {
      console.log(`  ${error.message}`);
    } else if (error instanceof Error) {
      logger.debug('WORKER', 'Worker not running during install', {}, error);
    } else {
      logger.debug('WORKER', 'Worker not running during install', {}, new Error(String(error)));
    }
  }

  if (!contextGenerated && !isMemIndexSourcePath(workspaceRoot)) {
    const rulesDir = path.join(workspaceRoot, '.windsurf', 'rules');
    const rulesFile = path.join(rulesDir, 'memindex-context.md');
    const placeholderContent = `# Memory Context from Past Sessions

*No context yet. Complete your first session and context will appear here.*

Use memindex's MCP search tools for manual memory queries.
`;
    writeContextFileSafely(rulesFile, placeholderContent, workspaceRoot);
    console.log(`  Created placeholder context file (will populate after first session)`);
  }

  registerWindsurfProject(workspaceRoot);
  console.log(`  Registered for auto-context updates`);
}

async function fetchWindsurfContextFromWorker(
  port: number,
  projectName: string,
  workspaceRoot: string,
): Promise<boolean> {
  const workerUrl = `http://${formatHostForUrl(getWorkerHost())}:${port}`;
  const healthResponse = await fetch(`${workerUrl}/api/readiness`);
  if (!healthResponse.ok) return false;

  const contextUrl = `${workerUrl}/api/context/inject?project=${encodeURIComponent(projectName)}`;
  const contextResponse = await fetch(contextUrl, await verifiedWorkerAuth(contextUrl));
  if (!contextResponse.ok) return false;

  const context = await contextResponse.text();
  if (context && context.trim()) {
    writeWindsurfContextFile(workspaceRoot, context);
    console.log(`  Generated initial context from existing memory`);
    return true;
  }
  return false;
}

export function uninstallWindsurfHooks(): number {
  console.log('\nUninstalling MemIndex Windsurf hooks...\n');

  if (existsSync(WINDSURF_HOOKS_JSON_PATH)) {
    try {
      removeMemIndexHookEntries();
    } catch (error) {
      if (error instanceof Error) {
        logger.error('WORKER', 'Could not parse hooks.json during uninstall', { path: WINDSURF_HOOKS_JSON_PATH }, error);
      } else {
        logger.error('WORKER', 'Could not parse hooks.json during uninstall', { path: WINDSURF_HOOKS_JSON_PATH }, new Error(String(error)));
      }
      console.log(`  Warning: could not parse hooks.json — leaving file intact to preserve other hooks`);
    }
  } else {
    console.log(`  No hooks.json found`);
  }

  const workspaceRoot = process.cwd();

  try {
    removeWindsurfContextAndUnregister(workspaceRoot);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\nUninstallation failed: ${message}`);
    return 1;
  }
}

function removeMemIndexHookEntries(): void {
  const parsed = parseJsonWithBom<Partial<WindsurfHooksJson>>(readFileSync(WINDSURF_HOOKS_JSON_PATH, 'utf-8'));
  // Uninstalling MemIndex must preserve every top-level key it does not own
  // and refuse unreadable shapes instead of coercing them to `{}`.
  if (!isPlainObject(parsed)) throw new Error('hooks.json is not an object we can edit');
  if (parsed.hooks !== undefined && parsed.hooks !== null && !isPlainObject(parsed.hooks)) {
    throw new Error('"hooks" in hooks.json is not an object we can edit');
  }
  const config: Record<string, unknown> = { ...parsed };
  const hooks = { ...(parsed.hooks ?? {}) } as Record<string, unknown>;

  for (const eventName of WINDSURF_HOOK_EVENTS) {
    const eventHooks = hooks[eventName];
    if (!Array.isArray(eventHooks) || eventHooks.length === 0) continue;
    const kept = eventHooks.filter(
      (hook) => !isMemIndexHookCommand((hook as Partial<WindsurfHookEntry> | null)?.command ?? ''),
    );
    if (kept.length === 0) delete hooks[eventName];
    else hooks[eventName] = kept;
  }

  if (Object.keys(hooks).length === 0) delete config.hooks;
  else config.hooks = hooks;

  if (Object.keys(config).length === 0) {
    unlinkSync(WINDSURF_HOOKS_JSON_PATH);
    console.log(`  Removed hooks.json (no hooks remaining)`);
  } else {
    writeJsonFileAtomic(WINDSURF_HOOKS_JSON_PATH, config);
    console.log(`  Removed memindex entries from hooks.json (other hooks preserved)`);
  }
}

function removeWindsurfContextAndUnregister(workspaceRoot: string): void {
  const contextFile = path.join(workspaceRoot, '.windsurf', 'rules', 'memindex-context.md');
  if (existsSync(contextFile)) {
    unlinkSync(contextFile);
    console.log(`  Removed context file`);
  }

  unregisterWindsurfProject(workspaceRoot);
  console.log(`  Unregistered from auto-context updates`);

  console.log(`\nUninstallation complete!\n`);
  console.log('Restart Windsurf to apply changes.');
}

export function checkWindsurfHooksStatus(): number {
  console.log('\nMemIndex Windsurf Hooks Status\n');

  if (existsSync(WINDSURF_HOOKS_JSON_PATH)) {
    console.log(`User-level: Installed`);
    console.log(`   Config: ${WINDSURF_HOOKS_JSON_PATH}`);

    let parsedConfig: Partial<WindsurfHooksJson> | null = null;
    try {
      parsedConfig = parseJsonWithBom(readFileSync(WINDSURF_HOOKS_JSON_PATH, 'utf-8'));
    } catch (error) {
      const normalizedError = error instanceof Error ? error : new Error(String(error));
      logger.error('WORKER', 'Unable to parse hooks.json', { path: WINDSURF_HOOKS_JSON_PATH }, normalizedError);
      console.log(`   Mode: Unable to parse hooks.json`);
    }

    if (parsedConfig) {
      const registeredEvents = WINDSURF_HOOK_EVENTS.filter(
        (event) => (parsedConfig?.hooks?.[event] ?? []).some(
          (hook) => isMemIndexHookCommand(hook.command)
        )
      );
      console.log(`   Events: ${registeredEvents.length}/${WINDSURF_HOOK_EVENTS.length} registered`);
      for (const event of registeredEvents) {
        console.log(`     - ${event}`);
      }
    }

    const contextFile = path.join(process.cwd(), '.windsurf', 'rules', 'memindex-context.md');
    if (existsSync(contextFile)) {
      console.log(`   Context: Active (current workspace)`);
    } else {
      console.log(`   Context: Not yet generated for this workspace`);
    }
  } else {
    console.log(`User-level: Not installed`);
    console.log(`\nNo hooks installed. Run: memindex windsurf install\n`);
  }

  console.log('');
  return 0;
}
