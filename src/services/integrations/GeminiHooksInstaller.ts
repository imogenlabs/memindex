// SPDX-License-Identifier: Apache-2.0
// Adapted from the upstream project; attribution is preserved in NOTICE.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { parseCommentedJson, writeCommentedJsonFileAtomic } from '../../shared/commented-json.js';
import { getBunAbsolutePath, getHookScriptAbsolutePath } from './install-paths.js';
import { resolveWorkerScript, type WorkerScriptSearchRoots } from '../../shared/worker-utils.js';
import { MARKETPLACE_ROOT } from '../../shared/paths.js';
import { GEMINI_HOOK_TIMEOUT_MS } from '../../shared/host-hook-limits.js';

type Command = { type?: string; name?: string; command?: string; timeout?: number; [key: string]: unknown };
type Rule = { hooks?: Command[]; [key: string]: unknown };
type Hooks = Record<string, Rule[]>;
type Settings = { hooks?: Hooks; [key: string]: unknown };
const EVENTS: Record<string, string> = {
  SessionStart: 'context', BeforeAgent: 'session-init', AfterTool: 'observation',
  AfterAgent: 'summarize', SessionEnd: 'session-end',
};
/** GEMINI_CLI_HOME names the parent of `.gemini`, the same rule the Gemini transcript importer follows. */
export function geminiSettingsPath(environment: NodeJS.ProcessEnv = process.env): string {
  const configuredHome = environment.GEMINI_CLI_HOME?.trim();
  return path.join(configuredHome ? path.resolve(configuredHome) : homedir(), '.gemini', 'settings.json');
}

/** Older MemIndex hooks in the same settings file must not capture twice. */
const LEGACY_COMMAND = /^(?:& )?"[^"\n]+" "[^"\n]+(?:hook-runner|worker-service)\.cjs" hook (gemini-cli|antigravity-cli) [a-z-]+$/;

export function isLegacyMemIndexHook(command: Command): boolean {
  return command?.name === 'memindex' && typeof command.command === 'string' && LEGACY_COMMAND.test(command.command);
}

function countHooks(hooks: Hooks | undefined, matches: (command: Command) => boolean): number {
  return Object.values(hooks ?? {}).reduce((total, rules) => total
    + (Array.isArray(rules) ? rules : []).reduce((count, rule) => count
      + (Array.isArray(rule?.hooks) ? rule.hooks.filter(matches).length : 0), 0), 0);
}

/** Gemini CLI runs hook commands through PowerShell on Windows, which runs a quoted path only after the `&` call operator. */
export function buildGeminiHooks(bun: string, worker: string, platform: NodeJS.Platform = process.platform): Hooks {
  const callOperator = platform === 'win32' ? '& ' : '';
  return Object.fromEntries(Object.entries(EVENTS).map(([event, handler]) => [event, [{
    hooks: [{ type: 'command', name: `memindex-${event}`, timeout: GEMINI_HOOK_TIMEOUT_MS,
      command: `${callOperator}"${bun}" "${worker}" hook gemini ${handler}` }],
  }]]));
}

function isOwn(command: Command): boolean {
  return command?.type === 'command' && typeof command.name === 'string'
    && Object.keys(EVENTS).some(event => command.name === `memindex-${event}`)
    && typeof command.command === 'string'
    && /^(?:& )?"[^"\n]+" "[^"\n]+[\\/]scripts[\\/]hook-runner\.cjs" hook gemini (context|session-init|observation|summarize|session-end)$/.test(command.command);
}

/** A hook memindex wrote: this release's, or an older release's. */
function isMemIndexHook(command: Command): boolean {
  return isOwn(command) || isLegacyMemIndexHook(command);
}

export function removeGeminiHooks(hooks: Hooks): Hooks {
  const next: Hooks = {};
  for (const [event, rules] of Object.entries(hooks)) {
    if (!Array.isArray(rules)) throw new Error(`hooks.${event} must be an array`);
    const kept = rules.map(rule => {
      if (!Array.isArray(rule?.hooks)) throw new Error(`hooks.${event} contains an invalid rule`);
      const remaining = rule.hooks.filter(command => !isMemIndexHook(command));
      if (remaining.length === rule.hooks.length) return rule;
      return remaining.length ? { ...rule, hooks: remaining } : null;
    }).filter((rule): rule is Rule => rule !== null);
    if (kept.length || rules.length === 0) next[event] = kept;
  }
  return next;
}

/** Resolve an installed hook runner, including cache-only installations. */
export function resolveGeminiHookScript(
  stableLookup: () => string | null = getHookScriptAbsolutePath,
  roots?: WorkerScriptSearchRoots,
): string | null {
  // Generic installers prefer the newest cache, which is later pruned. Gemini
  // settings persist across upgrades, so prefer the stable marketplace runner.
  const marketplace = path.join(roots?.marketplaceRoot ?? MARKETPLACE_ROOT, 'plugin', 'scripts', 'hook-runner.cjs');
  const explicitRoot = process.env.CLAUDE_PLUGIN_ROOT || process.env.PLUGIN_ROOT;
  if ((!explicitRoot || roots) && existsSync(marketplace)) return marketplace;
  const stable = stableLookup();
  if (stable) return stable;
  const worker = resolveWorkerScript(roots)?.scriptPath;
  const runner = worker ? path.join(path.dirname(worker), 'hook-runner.cjs') : null;
  return runner && existsSync(runner) ? runner : null;
}

function readSettings(file: string): Settings {
  if (!existsSync(file)) return {};
  const value = parseCommentedJson(readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Gemini settings must be a JSON object');
  const settings = value as Settings;
  if (settings.hooks !== undefined && (!settings.hooks || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks))) {
    throw new Error('Gemini hooks must be an object');
  }
  return settings;
}

export function manageGeminiHooks(
  action: 'install' | 'uninstall' | 'status',
  file = geminiSettingsPath(),
  resolveWorker: () => string | null = () => resolveGeminiHookScript(),
): number {
  try {
    const settings = readSettings(file);
    const cleaned = removeGeminiHooks(settings.hooks ?? {});
    if (action === 'status') {
      const installed = Object.keys(EVENTS).every(event => settings.hooks?.[event]?.some(rule => rule.hooks?.some(isOwn)));
      console.log(`Gemini CLI capture hooks: ${installed ? 'installed' : 'not installed'}`);
      const legacy = countHooks(settings.hooks, isLegacyMemIndexHook);
      if (legacy > 0) {
        console.log(`Found ${legacy} leftover memindex hook(s) from an older install in ${file}; they capture a second time. Run \`npx memindex gemini install\` or \`uninstall\` to remove them.`);
      }
      return installed ? 0 : 1;
    }
    if (action === 'uninstall' && countHooks(settings.hooks, isMemIndexHook) === 0) return 0;
    if (action === 'install') {
      const worker = resolveWorker();
      if (!worker) throw new Error('Cannot find hook-runner.cjs. Run npx memindex install first.');
      const own = buildGeminiHooks(getBunAbsolutePath(), worker);
      for (const [event, rules] of Object.entries(own)) cleaned[event] = [...(cleaned[event] ?? []), ...rules];
    }
    mkdirSync(path.dirname(file), { recursive: true });
    if (existsSync(file) && !existsSync(`${file}.memindex.bak`)) {
      writeFileSync(`${file}.memindex.bak`, readFileSync(file), { mode: 0o600 });
    }
    const removedLegacy = countHooks(settings.hooks, isLegacyMemIndexHook);
    writeCommentedJsonFileAtomic(file, { ...settings, hooks: cleaned });
    if (removedLegacy > 0) console.log(`Removed ${removedLegacy} leftover memindex hook(s) from an older install`);
    console.log(`Gemini CLI capture hooks ${action === 'install' ? 'installed' : 'removed'} in ${file}`);
    return 0;
  } catch (error) {
    console.error(`Gemini CLI hook setup failed: ${(error as Error).message}`);
    return 1;
  }
}

/**
 * The `npx memindex uninstall` step. Uninstall runs it for everyone, including
 * people who never ran `gemini install`, so settings.json is rewritten only when
 * it holds a hook memindex wrote. Returns 1 without touching the file when it
 * holds none, and otherwise what `gemini uninstall` returns.
 */
export function uninstallGeminiHooks(file = geminiSettingsPath()): number {
  if (countHooks(readSettings(file).hooks, isMemIndexHook) === 0) return 1;
  return manageGeminiHooks('uninstall', file);
}

export async function handleGeminiCommand(action: string | undefined): Promise<number> {
  if (action === 'install' || action === 'uninstall' || action === 'status') return manageGeminiHooks(action);
  console.log('Usage: memindex gemini <install|status|uninstall>');
  return action === undefined || action === 'help' ? 0 : 1;
}
