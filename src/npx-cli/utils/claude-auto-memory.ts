import { homedir } from 'os';
import { join, resolve } from 'path';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { claudeSettingsPath } from './paths.js';
import { readFlatSettings } from './settings.js';

const OWNERSHIP_KEY = 'MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED';
const OWNERSHIP_PATHS_KEY = 'MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED_PATHS';

function defaultClaudeSettingsPath(): string {
  return resolve(join(homedir(), '.claude', 'settings.json'));
}

function readOwnedPaths(settingsPath: string): string[] | null {
  const flat = readFlatSettings(settingsPath);
  if (!flat) return [];
  const rawPaths = flat[OWNERSHIP_PATHS_KEY];
  if (typeof rawPaths === 'string') {
    try {
      const parsed: unknown = JSON.parse(rawPaths);
      if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) {
        return parsed.map(item => resolve(item));
      }
    } catch {
      return [];
    }
  }
  if (flat[OWNERSHIP_KEY] === 'true') {
    return [defaultClaudeSettingsPath()];
  }
  return [];
}

/** True only when an install of memindex wrote the override itself. An unreadable record leaves the override in place. */
export function ownsClaudeAutoMemoryOverride(
  settingsPath: string = USER_SETTINGS_PATH,
  claudePath: string = claudeSettingsPath(),
): boolean {
  try {
    const owned = readOwnedPaths(settingsPath);
    return owned !== null && owned.includes(resolve(claudePath));
  } catch {
    return false;
  }
}

/** Written before the override, so a failed write stops the install instead of leaving an unowned key. */
export function recordClaudeAutoMemoryOwnership(
  settingsPath: string = USER_SETTINGS_PATH,
  claudePath: string = claudeSettingsPath(),
): void {
  const target = resolve(claudePath);
  let existing: string[] = [];
  try {
    existing = readOwnedPaths(settingsPath) ?? [];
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
): void {
  const target = resolve(claudePath);
  let existing: string[] = [];
  try {
    existing = readOwnedPaths(settingsPath) ?? [];
  } catch {
    existing = [];
  }
  const remaining = existing.filter(entry => entry !== target);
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
