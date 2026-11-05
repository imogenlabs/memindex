import { join } from 'path';
import { claudeSettingsPath, marketplaceDirectory, writeJsonFileAtomic } from '../utils/paths.js';
import { readJsonSafe } from '../../utils/json-utils.js';

export type StatusLineResult = 'set' | 'already-set' | 'kept-existing';

export function statusLineScriptPath(): string {
  return join(marketplaceDirectory(), 'plugin', 'scripts', 'statusline.cjs');
}

export function statusLineCommand(): string {
  return `node "${statusLineScriptPath()}"`;
}

function isOurStatusLine(value: unknown): boolean {
  const command = (value as { command?: unknown } | null)?.command;
  return typeof command === 'string' && command.includes('statusline.cjs') && command.includes('memindex');
}

// Sets the MemIndex status line only when the user has none. A status line they already chose is never replaced.
export function installClaudeStatusLine(): StatusLineResult {
  const settings = readJsonSafe<Record<string, unknown>>(claudeSettingsPath(), {});
  if (settings.statusLine !== undefined && settings.statusLine !== null) {
    return isOurStatusLine(settings.statusLine) ? 'already-set' : 'kept-existing';
  }
  settings.statusLine = { type: 'command', command: statusLineCommand(), padding: 0 };
  writeJsonFileAtomic(claudeSettingsPath(), settings);
  return 'set';
}

export function claudeHasStatusLine(): boolean {
  const settings = readJsonSafe<Record<string, unknown>>(claudeSettingsPath(), {});
  return settings.statusLine !== undefined && settings.statusLine !== null;
}
