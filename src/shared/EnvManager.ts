
import { createHash } from 'crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from 'fs';
import { parseEnv } from 'util';
import { basename } from 'path';
import { logger } from '../utils/logger.js';
import { paths, DEFAULT_CLAUDE_CONFIG_DIR } from './paths.js';
import { stripUtf8Bom } from './atomic-json.js';
import { SettingsDefaultsManager } from './SettingsDefaultsManager.js';
import { addMissingClaudeSettingsEnv } from './claude-settings-env.js';
import {
  readClaudeOAuthToken,
  writeStaleMarker,
  clearStaleMarker,
  resolveClaudeCredentialProfile,
  resolveEffectiveClaudeConfigDir,
  type ClaudeCredentialProfile,
  type OAuthTokenResult,
} from './oauth-token.js';

function resolveConfigDirProfileLabel(): string {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const { configDir, explicitConfigDir } = resolveClaudeCredentialProfile(settings.MEMINDEX_CLAUDE_CONFIG_DIR);
  return explicitConfigDir ? basename(configDir) : 'default';
}

export function credentialProfileKey(profile: ClaudeCredentialProfile): string {
  if (!profile.explicitConfigDir) return 'default';
  const suffix = createHash('sha256').update(profile.configDir.normalize('NFC')).digest('hex').slice(0, 8);
  return `${basename(profile.configDir)}#${suffix}`;
}

export function resolveConfigDirProfileKey(): string {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  return credentialProfileKey(resolveClaudeCredentialProfile(settings.MEMINDEX_CLAUDE_CONFIG_DIR));
}

export function envFilePath(): string {
  return process.env.MEMINDEX_ENV_FILE ?? paths.envFile();
}

const BLOCKED_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDECODE',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_ALWAYS_ENABLE_EFFORT',
];

const MODEL_OVERRIDE_ENV_VAR = /^ANTHROPIC_(?:MODEL|SMALL_FAST_MODEL|DEFAULT_(?:[A-Z0-9]+_)?MODEL)(?:_(?:NAME|DESCRIPTION|SUPPORTED_CAPABILITIES))?$/;

export interface MemIndexEnv {
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_BASE_URL?: string;
  ANTHROPIC_AUTH_TOKEN?: string;
  GEMINI_API_KEY?: string;
  GEMINI_API_KEYS?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_API_KEYS?: string;
  OPENAI_COMPAT_API_KEY?: string;
  OPENAI_COMPAT_API_KEYS?: string;
}

const CREDENTIAL_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'GEMINI_API_KEY',
  'GEMINI_API_KEYS',
  'OPENROUTER_API_KEY',
  'OPENROUTER_API_KEYS',
  'OPENAI_COMPAT_API_KEY',
  'OPENAI_COMPAT_API_KEYS',
] as const;

function parseEnvFile(content: string): Record<string, string> {
  // Windows editors (Notepad, PowerShell 5.1 "UTF8") prefix a BOM, which
  // parseEnv would otherwise glue onto the first key name.
  return parseEnv(stripUtf8Bom(content)) as Record<string, string>;
}

function quoteEnvValue(key: string, value: string): string {
  for (const candidate of [value, `'${value}'`, `"${value}"`]) {
    if (parseEnv(`VALUE=${candidate}\n`).VALUE === value) return candidate;
  }
  throw new Error(`Cannot preserve the value of ${key} in the env file`);
}

export function serializeEnvFile(env: Record<string, string>): string {
  const lines: string[] = [
    '# memindex credentials',
    '# This file stores keys and gateway settings for the memindex memory agent',
    '# Edit this file or use memindex settings to configure',
    '',
  ];

  for (const [key, value] of Object.entries(env)) {
    if (value) {
      lines.push(`${key}=${quoteEnvValue(key, value)}`);
    }
  }

  return lines.join('\n') + '\n';
}

export function loadMemIndexEnv(): MemIndexEnv {
  const envFile = envFilePath();
  if (!existsSync(envFile)) {
    return {};
  }

  try {
    const content = readFileSync(envFile, 'utf-8');
    const parsed = parseEnvFile(content);

    const result: MemIndexEnv = {};
    for (const key of CREDENTIAL_KEYS) {
      if (parsed[key]) result[key] = parsed[key];
    }

    return result;
  } catch (error: unknown) {
    logger.warn('ENV', 'Failed to load .env file', { path: envFile }, error instanceof Error ? error : new Error(String(error)));
    return {};
  }
}

export function saveMemIndexEnv(env: MemIndexEnv): void {
  const envFile = envFilePath();
  let existing: Record<string, string> = {};
  try {
    if (!existsSync(paths.dataDir())) {
      mkdirSync(paths.dataDir(), { recursive: true, mode: 0o700 });
    }
    chmodSync(paths.dataDir(), 0o700);

    existing = existsSync(envFile)
      ? parseEnvFile(readFileSync(envFile, 'utf-8'))
      : {};
  } catch (error) {
    const normalizedError = error instanceof Error ? error : new Error(String(error));
    logger.error('ENV', 'Failed to set up env directory or read existing env', {}, normalizedError);
    throw normalizedError;
  }

  const updated: Record<string, string> = { ...existing };

  for (const key of CREDENTIAL_KEYS) {
    const value = env[key];
    if (value === undefined) continue;
    if (value) {
      updated[key] = value;
    } else {
      delete updated[key];
    }
  }

  try {
    writeFileSync(envFile, serializeEnvFile(updated), { encoding: 'utf-8', mode: 0o600 });
    chmodSync(envFile, 0o600);
  } catch (error: unknown) {
    logger.error('ENV', 'Failed to save .env file', { path: envFile }, error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
}

export function buildIsolatedEnv(includeCredentials: boolean = true): Record<string, string> {
  const isolatedEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !BLOCKED_ENV_VARS.includes(key)) {
      isolatedEnv[key] = value;
    }
  }

  isolatedEnv.CLAUDE_CODE_ENTRYPOINT = 'sdk-ts';

  isolatedEnv.MEMINDEX_INTERNAL = '1';

  const configDirSettings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const { configDir, explicitConfigDir } = resolveClaudeCredentialProfile(configDirSettings.MEMINDEX_CLAUDE_CONFIG_DIR);
  if (explicitConfigDir) {
    isolatedEnv.CLAUDE_CONFIG_DIR = configDir;
  } else {
    delete isolatedEnv.CLAUDE_CONFIG_DIR;
    const transcriptConfigDir = configDirSettings.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR?.trim();
    if (transcriptConfigDir) {
      isolatedEnv.CLAUDE_CONFIG_DIR = resolveEffectiveClaudeConfigDir(transcriptConfigDir);
    }
  }

  addMissingClaudeSettingsEnv(isolatedEnv, isolatedEnv.CLAUDE_CONFIG_DIR ?? DEFAULT_CLAUDE_CONFIG_DIR);

  if (includeCredentials) {
    const credentials = loadMemIndexEnv();

    for (const key of CREDENTIAL_KEYS) {
      const value = credentials[key];
      if (value) isolatedEnv[key] = value;
    }

  }

  const usesCloudBackend = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']
    .some(key => {
      const value = isolatedEnv[key]?.trim().toLowerCase();
      return !!value && value !== '0' && value !== 'false';
    });
  if (!isolatedEnv.ANTHROPIC_BASE_URL && !usesCloudBackend) {
    for (const key of Object.keys(isolatedEnv)) {
      if (MODEL_OVERRIDE_ENV_VAR.test(key) || key === 'CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY') delete isolatedEnv[key];
    }
  }

  return isolatedEnv;
}

const STORED_LOGIN_REFRESH_MARGIN_MS = 15 * 60_000;

function isNearExpiry(expiresAt: number | undefined): boolean {
  return expiresAt !== undefined && expiresAt - STORED_LOGIN_REFRESH_MARGIN_MS <= Date.now();
}

export async function buildIsolatedEnvWithFreshOAuth(
  includeCredentials: boolean = true,
  { onUnusableLogin }: { onUnusableLogin?: (reason: string) => void } = {},
): Promise<Record<string, string>> {
  const isolatedEnv = buildIsolatedEnv(includeCredentials);

  delete isolatedEnv.CLAUDE_CODE_OAUTH_TOKEN;

  if (!includeCredentials) return isolatedEnv;

  if (isolatedEnv.ANTHROPIC_BASE_URL) {
    clearStaleMarker();
    return isolatedEnv;
  }
  if (isolatedEnv.ANTHROPIC_API_KEY || isolatedEnv.ANTHROPIC_AUTH_TOKEN) {
    clearStaleMarker();
    return isolatedEnv;
  }

  const settings = SettingsDefaultsManager.loadFromFile(paths.settings());
  const credentialProfile = resolveClaudeCredentialProfile(settings.MEMINDEX_CLAUDE_CONFIG_DIR);
  const childConfigDir = isolatedEnv.CLAUDE_CONFIG_DIR ?? DEFAULT_CLAUDE_CONFIG_DIR;
  // An explicit CLAUDE_CONFIG_DIR selects a different Keychain profile even at the default path.
  const childUsesCredentialStore = credentialProfile.configDir.normalize('NFC') === childConfigDir.normalize('NFC')
    && credentialProfile.explicitConfigDir === Boolean(isolatedEnv.CLAUDE_CONFIG_DIR);

  let result: OAuthTokenResult;
  try {
    result = await readClaudeOAuthToken();
  } catch (error) {
    logger.warn(
      'OAUTH',
      'OAuth token read failed unexpectedly; proceeding without token',
      {},
      error instanceof Error ? error : new Error(String(error)),
    );
    onUnusableLogin?.(`the credential store read failed: ${error instanceof Error ? error.message : String(error)}`);
    return isolatedEnv;
  }

  switch (result.kind) {
    case 'present':
      // The Linux CLI reads its credentials file, not our libsecret entry.
      const childCanReadLogin = result.source === 'credentials-file'
        || (result.source === 'keychain' && process.platform !== 'linux');
      if (childCanReadLogin && isNearExpiry(result.expiresAt) && childUsesCredentialStore) {
        logger.info('OAUTH', 'Stored Claude Code login is about to be refreshed; leaving it to the CLI', {
          source: result.source,
          expiresAt: result.expiresAt,
        });
        clearStaleMarker();
        break;
      }
      isolatedEnv.CLAUDE_CODE_OAUTH_TOKEN = result.token;
      logger.info('OAUTH', 'Injected fresh CLAUDE_CODE_OAUTH_TOKEN at spawn-time', {
        source: result.source,
        expiresAt: result.expiresAt,
      });
      clearStaleMarker();
      break;
    case 'expired':
      logger.warn(
        'OAUTH',
        `Refusing to inject expired CLAUDE_CODE_OAUTH_TOKEN: ${result.reason}. Run /login in Claude Code (or \`claude auth login\` in a terminal) to refresh it.`,
        { expiresAt: result.expiresAt },
      );
      writeStaleMarker(result.reason);
      break;
    case 'absent':
      logger.warn('OAUTH', `No Claude Code login could be read for the observer (${result.reason}); the observer will rely on the CLI finding its own login. If observations fail with "Not logged in", put a \`claude setup-token\` token in ~/.memindex/.env as CLAUDE_CODE_OAUTH_TOKEN.`);
      clearStaleMarker();
      break;
  }

  if (result.kind === 'absent' || (result.kind === 'expired' && result.loginEnded !== undefined)) {
    onUnusableLogin?.(result.reason);
  }
  return isolatedEnv;
}

export function getCredential(key: keyof MemIndexEnv): string | undefined {
  const env = loadMemIndexEnv();
  return env[key];
}

export function hasAnthropicApiKey(): boolean {
  const env = loadMemIndexEnv();
  return !!env.ANTHROPIC_API_KEY;
}

export function hasAnthropicAuthToken(): boolean {
  const env = loadMemIndexEnv();
  return !!env.ANTHROPIC_AUTH_TOKEN;
}

export function getAuthMethodDescription(): string {
  if (hasAnthropicApiKey()) {
    return 'API key (from ~/.memindex/.env)';
  }
  if (hasAnthropicAuthToken()) {
    return 'Gateway auth token (from ~/.memindex/.env)';
  }
  const profile = resolveConfigDirProfileLabel();
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) {
    return `Claude Code OAuth token (env, refreshed via keychain at spawn) profile=${profile}`;
  }
  return `Claude Code OAuth token (read from the Claude Code credential store at spawn) profile=${profile}`;
}
