import { existsSync, readFileSync } from 'fs';
import { logger } from './logger.js';
import { SettingsDefaultsManager } from '../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../shared/paths.js';
import { stripUtf8Bom } from '../shared/atomic-json.js';

import {
  BUILTIN_REDACTION_PATTERNS as CORE_REDACTION_PATTERNS,
  matchAfterEscapedWhitespace,
  redactSensitive as redactSensitiveCore,
  redactJsonStrings as redactJsonStringsCore,
  resetRedactionPatternCache,
  type RedactionConfig, type RedactionPattern, type RedactionResult,
} from './redaction-core.js';
export {
  MAX_INPUT_CHARS,
  OVERSIZE_MARKER,
  REDACTION_MARKER_HINT,
  hasRedactionMarker,
  CREDENTIAL_READER_PATTERN_NAME,
  CREDENTIAL_READER_MARKER,
  isCredentialReaderCommand,
  redactCredentialReaderResponse,
} from './redaction-core.js';
export type { RedactionPattern, RedactionConfig, RedactionResult } from './redaction-core.js';

// The worker's own secret stays here, the one reviewed file that names its header.
const WORKER_SECRET_PATTERN = matchAfterEscapedWhitespace(
  { name: 'memindex_worker_secret', regex: /(?<=\bworker-secret=|\bX-Memindex-Secret\s*:\s*)[a-f0-9]{64}(?![a-f0-9])/gi },
);
const MEMINDEX_KEY_AT = CORE_REDACTION_PATTERNS.findIndex(pattern => pattern.name === 'memindex_key');
export const BUILTIN_REDACTION_PATTERNS: RedactionPattern[] = [
  ...CORE_REDACTION_PATTERNS.slice(0, MEMINDEX_KEY_AT),
  WORKER_SECRET_PATTERN,
  ...CORE_REDACTION_PATTERNS.slice(MEMINDEX_KEY_AT),
];

export function redactSensitive(input: string, config: RedactionConfig): RedactionResult {
  return redactSensitiveCore(input, config, logger, BUILTIN_REDACTION_PATTERNS);
}
export function redactJsonStrings<T>(value: T, config: RedactionConfig = getRedactionConfig()): T {
  return redactJsonStringsCore(value, config, logger, BUILTIN_REDACTION_PATTERNS);
}

interface RedactionSettings {
  MEMINDEX_REDACT_ENABLED: string;
  MEMINDEX_REDACT_DISABLED_BUILTINS: string;
  MEMINDEX_REDACT_CUSTOM_PATTERNS: string;
  MEMINDEX_REDACT_LOG_MATCHES: string;
  [key: string]: string;
}

// settings.json is hand-edited JSON, so custom patterns may be saved as a JSON
// array as well as the JSON text of one (an env override is always text).
function safeParseCustomPatterns(raw: unknown): { name: string; regex: string }[] {
  let parsed = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '') return [];
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      logger.warn('REDACT', 'failed to parse MEMINDEX_REDACT_CUSTOM_PATTERNS as JSON',
        undefined, error instanceof Error ? error : new Error(String(error)));
      return [];
    }
  }
  if (!Array.isArray(parsed)) {
    logger.warn('REDACT', 'MEMINDEX_REDACT_CUSTOM_PATTERNS is not a JSON array, ignoring');
    return [];
  }
  return parsed.filter((p) => p && typeof p.name === 'string' && typeof p.regex === 'string');
}

export function loadRedactionConfig(settings: Partial<RedactionSettings>): RedactionConfig {
  return {
    enabled: (settings.MEMINDEX_REDACT_ENABLED ?? SettingsDefaultsManager.get('MEMINDEX_REDACT_ENABLED')) === 'true',
    disabledBuiltinPatterns: (settings.MEMINDEX_REDACT_DISABLED_BUILTINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    customPatterns: safeParseCustomPatterns(settings.MEMINDEX_REDACT_CUSTOM_PATTERNS ?? '[]'),
    logMatches: settings.MEMINDEX_REDACT_LOG_MATCHES === 'true',
  };
}

let cachedConfig: RedactionConfig | null = null;
let cacheStamp = 0;
const CACHE_TTL_MS = 5000;
let lastLoadedConfig: RedactionConfig | null = null;
let warnedUnreadableSettings = false;
let redactingLog = false;

const BUILTINS_ONLY: RedactionConfig = { enabled: true, disabledBuiltinPatterns: [], customPatterns: [], logMatches: false };

function readSettingsText(settingsPath: string): string | null {
  if (!existsSync(settingsPath)) return null;
  try {
    return readFileSync(settingsPath, 'utf-8');
  } catch {
    return '';
  }
}

function isUnreadableSettings(text: string | null): text is string {
  if (text === null) return false;
  try {
    const parsed: unknown = JSON.parse(stripUtf8Bom(text));
    return parsed === null || typeof parsed !== 'object' || Array.isArray(parsed);
  } catch {
    return true;
  }
}

function configForUnreadableSettings(settingsPath: string, loaded: RedactionConfig): RedactionConfig {
  if (process.env.MEMINDEX_REDACT_ENABLED === 'false') return loaded;
  if (!warnedUnreadableSettings) {
    warnedUnreadableSettings = true;
    logger.warn('REDACT', 'settings.json could not be read; secret redaction stays on until it is repaired', {
      settingsPath,
      using: lastLoadedConfig?.enabled ? 'the last configuration that loaded' : 'the built-in patterns',
    });
  }
  return lastLoadedConfig?.enabled ? lastLoadedConfig : BUILTINS_ONLY;
}

export function getRedactionConfig(settingsPath: string = USER_SETTINGS_PATH): RedactionConfig {
  const now = Date.now();
  if (cachedConfig && now - cacheStamp < CACHE_TTL_MS) {
    return cachedConfig;
  }
  const wasRedactingLog = redactingLog;
  redactingLog = true;
  try {
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    const loaded = loadRedactionConfig(settings as unknown as Partial<RedactionSettings>);
    const text = readSettingsText(settingsPath);
    if (isUnreadableSettings(text)) {
      cachedConfig = configForUnreadableSettings(settingsPath, loaded);
    } else {
      cachedConfig = loaded;
      lastLoadedConfig = loaded;
    }
    cacheStamp = now;
    return cachedConfig;
  } finally {
    redactingLog = wasRedactingLog;
  }
}

export function redactForLog(text: string): string {
  const builtins = redactSensitive(text, BUILTINS_ONLY).redacted;
  if (redactingLog) return builtins;
  redactingLog = true;
  try {
    const config = existsSync(USER_SETTINGS_PATH) ? getRedactionConfig() : loadRedactionConfig(process.env);
    return redactSensitive(builtins, { ...config, logMatches: false }).redacted;
  } finally {
    redactingLog = false;
  }
}

/** The start of `text` for a log line. Redacted before the cut, so a secret that crosses it is still recognized. */
export function redactedLogPreview(text: string, maxCharacters: number): string {
  const safeText = redactForLog(text);
  return safeText.length > maxCharacters ? `${safeText.substring(0, maxCharacters)}...` : safeText;
}

export function _resetRedactionConfigCache(): void {
  resetRedactionPatternCache();
  cachedConfig = null;
  cacheStamp = 0;
  lastLoadedConfig = null;
  warnedUnreadableSettings = false;
}
