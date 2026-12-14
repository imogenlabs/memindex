import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';
import { parseJsonWithBom } from '../../shared/atomic-json.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { claudeSettingsPath } from './paths.js';
import { readFlatSettings } from './settings.js';

const OWNERSHIP_KEY = 'MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED';
const OWNERSHIP_PATHS_KEY = 'MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED_PATHS';

function defaultClaudeSettingsPath(): string {
  return resolve(join(homedir(), '.claude', 'settings.json'));
}

function hasAutoMemoryOverride(claudePath: string): boolean {
  try {
    if (!existsSync(claudePath)) return false;
    const parsed: unknown = parseJsonWithBom(readFileSync(claudePath, 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const env = (parsed as Record<string, unknown>).env;
    if (!env || typeof env !== 'object' || Array.isArray(env)) return false;
    return (env as Record<string, unknown>).CLAUDE_CODE_DISABLE_AUTO_MEMORY === '1';
  } catch {
    return false;
  }
}

type OwnershipState =
  | { kind: 'scoped'; paths: string[] }
  | { kind: 'legacy' }
  | { kind: 'none' };

function readOwnershipState(settingsPath: string): OwnershipState {
  const flat = readFlatSettings(settingsPath);
  if (!flat) return { kind: 'none' };
  const rawPaths = flat[OWNERSHIP_PATHS_KEY];
  if (typeof rawPaths === 'string') {
    try {
      const parsed: unknown = JSON.parse(rawPaths);
      if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) {
        return { kind: 'scoped', paths: parsed.map(item => resolve(item)) };
      }
    } catch {
      return { kind: 'none' };
    }
  }
  if (flat[OWNERSHIP_KEY] === 'true') {
    return { kind: 'legacy' };
  }
  return { kind: 'none' };
}

function legacyMatchesProfile(target: string, defaultPath: string): boolean {
  const resolvedDefault = resolve(defaultPath);
  if (target === resolvedDefault) return true;
  // A legacy install with a custom CLAUDE_CONFIG_DIR wrote only the boolean key.
  // When the default profile does not hold the override, that legacy record belongs to the custom profile.
  return !hasAutoMemoryOverride(resolvedDefault);
}

/** True only when an install of memindex wrote the override itself. An unreadable record leaves the override in place. */
export function ownsClaudeAutoMemoryOverride(
  settingsPath: string = USER_SETTINGS_PATH,
  claudePath: string = claudeSettingsPath(),
  defaultPath: string = defaultClaudeSettingsPath(),
): boolean {
  try {
    const state = readOwnershipState(settingsPath);
    const target = resolve(claudePath);
    if (state.kind === 'scoped') return state.paths.includes(target);
    if (state.kind === 'legacy') return legacyMatchesProfile(target, defaultPath);
    return false;
  } catch {
    return false;
  }
}

/** Written before the override, so a failed write stops the install instead of leaving an unowned key. */
export function recordClaudeAutoMemoryOwnership(
  settingsPath: string = USER_SETTINGS_PATH,
  claudePath: string = claudeSettingsPath(),
  defaultPath: string = defaultClaudeSettingsPath(),
): void {
  const target = resolve(claudePath);
  let existing: string[] = [];
  try {
    const state = readOwnershipState(settingsPath);
    if (state.kind === 'scoped') {
      existing = state.paths;
    } else if (state.kind === 'legacy') {
      const resolvedDefault = resolve(defaultPath);
      existing = target === resolvedDefault || hasAutoMemoryOverride(resolvedDefault) ? [resolvedDefault] : [];
    }
  } catch {
    existing = [];
  }
  const next = existing.includes(target) ? existing : [...existing, target];
  const result = updateSettingsDocument(settingsPath, {
    [OWNERSHIP_KEY]: 'true',
    [OWNERSHIP_PATHS_KEY]: JSON.stringify(next),
  });
  if (result.status === 'refused') throw result.error instanceof Error ? result.error : new Error(String(result.error));
}

export function forgetClaudeAutoMemoryOwnership(
  settingsPath: string = USER_SETTINGS_PATH,
  claudePath: string = claudeSettingsPath(),
  defaultPath: string = defaultClaudeSettingsPath(),
): void {
  const target = resolve(claudePath);
  let remaining: string[] = [];
  try {
    const state = readOwnershipState(settingsPath);
    if (state.kind === 'scoped') {
      remaining = state.paths.filter(entry => entry !== target);
    } else if (state.kind === 'legacy') {
      const resolvedDefault = resolve(defaultPath);
      remaining = legacyMatchesProfile(target, resolvedDefault) ? [] : [resolvedDefault];
    }
  } catch {
    remaining = [];
  }
  const result = remaining.length > 0
    ? updateSettingsDocument(settingsPath, {
      [OWNERSHIP_KEY]: 'true',
      [OWNERSHIP_PATHS_KEY]: JSON.stringify(remaining),
    })
    : updateSettingsDocument(settingsPath, {}, {}, document => {
      delete document[OWNERSHIP_KEY];
      delete document[OWNERSHIP_PATHS_KEY];
    });
  if (result.status === 'refused') throw result.error instanceof Error ? result.error : new Error(String(result.error));
}

/** Remove the native-memory override used by memindex, preserving every other host setting. */
export function clearClaudeAutoMemoryOverride(settings: Record<string, any>): boolean {
  if (!settings.env || typeof settings.env !== 'object' || Array.isArray(settings.env)
    || !Object.prototype.hasOwnProperty.call(settings.env, 'CLAUDE_CODE_DISABLE_AUTO_MEMORY')
    || settings.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY !== '1') {
    return false;
  }
  delete settings.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
  if (Object.keys(settings.env).length === 0) {
    delete settings.env;
  }
  return true;
}
