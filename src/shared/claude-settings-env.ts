import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { logger } from '../utils/logger.js';
import { parseJsonWithBom } from './atomic-json.js';

const PROXY_VAR = /^(?:https?|no)_proxy$/i;
const BETAS_VAR = 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS';

function isPassedThrough(key: string): boolean {
  return PROXY_VAR.test(key) || key === BETAS_VAR;
}

export function readClaudeSettingsEnv(configDir: string): Record<string, string> {
  const file = join(configDir, 'settings.json');
  if (!existsSync(file)) return {};
  try {
    const parsed: unknown = parseJsonWithBom(readFileSync(file, 'utf-8'));
    const env = (parsed as { env?: unknown } | null)?.env;
    if (env === null || typeof env !== 'object' || Array.isArray(env)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
      if (!isPassedThrough(key)) continue;
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
      const text = String(value);
      if (text !== '') result[key] = text;
    }
    return result;
  } catch (error) {
    logger.warn('ENV', 'Could not read the env block of Claude settings.json', { file }, error instanceof Error ? error : new Error(String(error)));
    return {};
  }
}

export function addMissingClaudeSettingsEnv(target: Record<string, string>, configDir: string): void {
  const filled: string[] = [];
  const present = new Set(Object.keys(target).map(key => key.toLowerCase()));
  for (const [key, value] of Object.entries(readClaudeSettingsEnv(configDir))) {
    if (present.has(key.toLowerCase())) continue;
    target[key] = value;
    present.add(key.toLowerCase());
    filled.push(key);
  }
  if (filled.length > 0) {
    logger.debug('ENV', 'Passing settings from Claude settings.json env to the note writer', { configDir, names: filled.join(',') });
  }
}
