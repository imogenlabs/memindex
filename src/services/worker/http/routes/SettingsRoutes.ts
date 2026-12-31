import { QUOTA_FALLBACK_OPTIONS } from '../../../../ui/provider-options.js';

import express, { Request, Response } from 'express';
import { z } from 'zod';
import path from 'path';
import { existsSync, renameSync } from 'fs';
import { getPackageRoot, paths, expandTilde } from '../../../../shared/paths.js';
import { logger } from '../../../../utils/logger.js';
import { parseProviderBySource } from '../../../../shared/note-writer-switches.js';
import { SettingsManager } from '../../SettingsManager.js';
import { MIN_CONTEXT_WINDOW_TOKENS, OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS } from '../../context-window.js';
import { ModeManager } from '../../../domain/ModeManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { clearPortCache } from '../../../../shared/worker-utils.js';
import { snapshotDependencyHealth } from '../../../../shared/dependency-health.js';
import { withLegacySettingKeys } from '../../../../shared/env-compat.js';
import { ensureSettingsDocument, updateSettingsDocument } from '../../../../shared/settings-document.js';
import { parseContextCountValue } from '../../../../shared/context-count.js';
import { OPENROUTER_REASONING_EFFORTS, parseOpenRouterReasoningEffort } from '../../OpenRouterProvider.js';
import { CODEX_REASONING_EFFORTS, isCodexReasoningEffort } from '../../CodexProvider.js';
import { emitContextInvalidation, noteUserSettingsSaved } from '../../../../shared/context-invalidation.js';

const toggleMcpSchema = z.object({
  enabled: z.boolean(),
}).passthrough();

const updateSettingsSchema = z.object({}).passthrough();

// GET /api/settings has no auth. Secrets are masked via SECRET_SETTING_KEYS,
// derived from the file-only set below plus the explicit credential list.
// A bare /API_KEY|_TOKEN|SECRET/i regex over ALL keys would also match
// MEMINDEX_CONTEXT_SHOW_READ_TOKENS / SHOW_WORK_TOKENS (boolean display prefs)
// and corrupt them on every GET.

export const FILE_ONLY_SETTING_KEYS = new Set([
  'MEMINDEX_DATA_DIR',
  'MEMINDEX_WORKER_HOST',
  // The port is a bind-time setting: the running worker binds once at startup
  // and never rebinds. If a save over HTTP switched it, short-lived hook
  // processes would resolve the new port, find nothing listening, and
  // ensureWorkerAliveOnce() would spawn a SECOND worker on the same
  // MEMINDEX_DATA_DIR — two processes writing one SQLite database and
  // Chroma index, while the open viewer still talks to the old port. Same
  // boundary as MEMINDEX_WORKER_HOST: edit settings.json, restart the worker.
  'MEMINDEX_WORKER_PORT',
  'CLAUDE_CODE_PATH',
  'MEMINDEX_CODEX_PATH',
  'MEMINDEX_CHROMA_UVX_PATH',
  'MEMINDEX_OPENROUTER_BASE_URL',
  'MEMINDEX_OPENAI_COMPAT_BASE_URL',
  'MEMINDEX_OPENAI_COMPAT_PRESET',
  // These two name the Claude credential profile: the directory the OAuth
  // token is read from and the one the SDK child inherits as
  // CLAUDE_CONFIG_DIR. On Linux and Windows that directory holds the
  // credential file itself (src/shared/oauth-token.ts readStoredClaudeCredential);
  // on macOS the keychain lookup is derived from the path and falls back to the
  // same file. A caller that could rewrite either over HTTP could point the
  // credential store at a directory it controls and have the worker inject
  // that directory's token into every SDK child it spawns, or read a
  // .credentials.json from any path it names. File/env only, like the bind
  // and endpoint selectors above.
  'MEMINDEX_CLAUDE_CONFIG_DIR',
  'MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR',
]);

// The GET mask set, derived from every credential-shaped file-only key above
// plus the explicit credentials that are not file-only. The file-only scope is
// what makes the shape test safe — display prefs like
// MEMINDEX_CONTEXT_SHOW_READ_TOKENS are not file-only, so they are never
// masked. settings-mask-derivation.test.ts pins the derivation.
const CREDENTIAL_SHAPED_KEY = /TOKEN|SECRET|API_KEY|_KEYS$|PASSWORD|PROFILE/;
export const SECRET_SETTING_KEYS: ReadonlySet<string> = new Set<string>([
  ...[...FILE_ONLY_SETTING_KEYS].filter(key => CREDENTIAL_SHAPED_KEY.test(key)),
  'MEMINDEX_GEMINI_API_KEY',
  'MEMINDEX_GEMINI_API_KEYS',
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_API_KEYS',
  'MEMINDEX_OPENAI_COMPAT_API_KEY',
  'MEMINDEX_OPENAI_COMPAT_API_KEYS',
  'MEMINDEX_OPENAI_COMPAT_PROFILES',
  'MEMINDEX_OPENAI_COMPAT_PRIMARY_PROFILE',
  'MEMINDEX_OPENAI_COMPAT_FALLBACK_PROFILE',
  'MEMINDEX_OPENAI_COMPAT_FALLBACK_API_KEY',
  'MEMINDEX_OPENAI_COMPAT_FALLBACK_API_KEYS',
  'MEMINDEX_CHROMA_API_KEY',
  'MEMINDEX_CLOUD_SYNC_TOKEN',
  'MEMINDEX_SERVER_API_KEY',
  'MEMINDEX_SERVER_BETA_API_KEY',
  'MEMINDEX_LOCAL_API_TOKEN',
  'MEMINDEX_WORKER_INGEST_TOKEN',
  'MEMINDEX_TV_TOKEN',
  'MEMINDEX_JIRA_API_TOKEN',
  'MEMINDEX_REDIS_URL',
  'MEMINDEX_GROK_BOT_WEBHOOK_SECRET',
  'MEMINDEX_GROK_BOT_WEBHOOK_URL',
]);

function maskSecretString(value: string): string {
  if (value.length <= 4) return '*'.repeat(value.length);
  return `${'*'.repeat(value.length - 4)}${value.slice(-4)}`;
}

// Keys that only say whether a value is set; not even its last characters are shown.
const PRESENCE_ONLY_KEYS = new Set(['MEMINDEX_JIRA_API_TOKEN']);
const PRESENCE_MASK = '[set]';

function maskSecretValue(value: unknown, key = ''): unknown {
  if (value === undefined || value === null || value === '') return value;
  if (PRESENCE_ONLY_KEYS.has(key)) return PRESENCE_MASK;
  if (typeof value === 'string') return maskSecretString(value);
  if (Array.isArray(value)) return value.map(entry => (typeof entry === 'string' ? maskSecretString(entry) : '****'));
  return '****';
}

function isUnchangedMaskedSecret(incoming: unknown, stored: unknown, key = ''): boolean {
  if (incoming === undefined || incoming === null || incoming === '') return false;
  return JSON.stringify(incoming) === JSON.stringify(maskSecretValue(stored, key));
}

function settingsChangedBy(posted: Record<string, unknown>, onDisk: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(posted).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(onDisk[key])),
  );
}

function redactSecretSettings<T extends object>(settings: T): T {
  const redacted: Record<string, unknown> = { ...(settings as Record<string, unknown>) };
  for (const key of SECRET_SETTING_KEYS) {
    if (key in redacted) {
      redacted[key] = maskSecretValue(redacted[key], key);
    }
  }
  return redacted as T;
}

function withoutEnvironmentEchoes(posted: Record<string, unknown>, settingsPath: string): Record<string, unknown> {
  const shown = redactSecretSettings(SettingsDefaultsManager.loadFromFile(settingsPath)) as unknown as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(posted).filter(([key, value]) =>
      process.env[key] === undefined || JSON.stringify(value) !== JSON.stringify(shown[key])),
  );
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function splitHostHeader(hostHeader: string): { hostname: string; port: string } {
  if (hostHeader.startsWith('[')) {
    const match = hostHeader.match(/^\[([^\]]+)\](?::(\d+))?$/);
    return { hostname: match?.[1] ?? hostHeader, port: match?.[2] ?? '80' };
  }
  const colon = hostHeader.lastIndexOf(':');
  if (colon === -1) return { hostname: hostHeader, port: '80' };
  return { hostname: hostHeader.slice(0, colon), port: hostHeader.slice(colon + 1) };
}

export function isForeignLoopbackBrowserWrite(req: Pick<Request, 'headers'>): boolean {
  const rawOrigin = req.headers?.origin;
  if (Array.isArray(rawOrigin)) return true;
  const origin = rawOrigin;
  if (typeof origin !== 'string' || origin.length === 0) return false;

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return true;
  }
  if (originUrl.protocol !== 'http:') return true;
  if (!LOOPBACK_HOSTNAMES.has(originUrl.hostname)) return true;

  const rawHost = req.headers?.host;
  if (Array.isArray(rawHost)) return true;
  const hostHeader = rawHost;
  if (typeof hostHeader !== 'string' || hostHeader.length === 0) return true;

  const { hostname, port } = splitHostHeader(hostHeader);
  if (!LOOPBACK_HOSTNAMES.has(hostname)) return true;

  const originPort = originUrl.port || '80';
  return originPort !== port;
}

/**
 * True when a GET comes from a browser page other than the worker's own. A
 * read that runs something for the caller needs more than the write guard: a
 * `no-cors` fetch or an `<img src>` sends no Origin, so this also refuses a
 * foreign Referer and a `same-site`/`cross-site` fetch with neither header
 * (another localhost port is same-site). Requests with no Origin, Referer or
 * Sec-Fetch-Site (hooks, the CLI, the MCP server) and `same-origin`/`none`
 * fetches pass. Exported for tests.
 */
export function isForeignBrowserRead(req: Pick<Request, 'headers'>, isOwnOrigin?: (origin: string) => boolean): boolean {
  const rawOrigin = req.headers?.origin;
  if (isForeignLoopbackBrowserWrite(req) && !(typeof rawOrigin === 'string' && isOwnOrigin?.(rawOrigin))) return true;
  const rawReferer = req.headers?.referer;
  if (Array.isArray(rawReferer)) return true;
  const hasReferer = typeof rawReferer === 'string' && rawReferer.length > 0;
  if (hasReferer) {
    let refererOrigin: string;
    try {
      refererOrigin = new URL(rawReferer).origin;
    } catch {
      return true;
    }
    if (isForeignLoopbackBrowserWrite({ headers: { origin: refererOrigin, host: req.headers.host } }) && !isOwnOrigin?.(refererOrigin)) return true;
  }
  const site = req.headers?.['sec-fetch-site'];
  if (site === 'same-site' || site === 'cross-site') {
    const hasOrigin = typeof req.headers.origin === 'string' && req.headers.origin.length > 0;
    if (!hasOrigin && !hasReferer) return true;
  }
  return false;
}

// The worker's Host middleware runs before routes. A TLS terminator can forward
// over HTTP or change Host, so also recognize the configured public viewer URL.
// Shared with the viewer's SSE read, which refuses a foreign browser page the
// same way: the viewer's own page (loopback, LAN, or the published URL) passes,
// any other page does not.
export function isOwnViewerOrigin(req: Request, origin: string, publicUrl: string): boolean {
  const site = req.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  if (!URL.canParse(origin)) return false;
  const viewer = new URL(origin);
  if (viewer.protocol !== 'http:' && viewer.protocol !== 'https:') return false;
  const host = req.get('host');
  if (host && (site === 'same-origin' || viewer.protocol === `${req.protocol}:`)) {
    const servingUrl = `${viewer.protocol}//${host}`;
    if (URL.canParse(servingUrl) && new URL(servingUrl).origin === viewer.origin) return true;
  }
  return typeof publicUrl === 'string' && URL.canParse(publicUrl) && new URL(publicUrl).origin === viewer.origin;
}

export class SettingsRoutes extends BaseRouteHandler {
  constructor(
    private settingsManager: SettingsManager,
    private publicViewerUrl = ''
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/settings', this.handleGetSettings.bind(this));
    app.post('/api/settings', validateBody(updateSettingsSchema), this.handleUpdateSettings.bind(this));
    app.get('/api/settings/dependency-health', this.handleGetDependencyHealth.bind(this));

    app.get('/api/mcp/status', this.handleGetMcpStatus.bind(this));
    app.post('/api/mcp/toggle', validateBody(toggleMcpSchema), this.handleToggleMcp.bind(this));
  }

  private handleGetSettings = this.wrapHandler((req: Request, res: Response): void => {
    // Read guard: a page other than the viewer's own must not read the settings
    // document, even masked. CORS admits any http://localhost:* page, so without
    // this a co-resident dev server (or an npm postinstall's page) reads config.
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: "Settings are only available to the worker's own viewer" });
      return;
    }
    const settingsPath = paths.settings();
    ensureSettingsDocument(settingsPath, SettingsDefaultsManager.getAllDefaults());
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
    res.json(redactSecretSettings(settings));
  });

  private handleGetDependencyHealth = this.wrapHandler((_req: Request, res: Response): void => {
    res.json(snapshotDependencyHealth());
  });

  private handleUpdateSettings = this.wrapHandler((req: Request, res: Response): void => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({
        success: false,
        error: 'Settings writes from a different localhost origin are not allowed'
      });
      return;
    }

    const settingsPath = paths.settings();

    const posted = withoutEnvironmentEchoes(req.body, settingsPath);
    const validation = this.validateSettings(
      settingsChangedBy(posted, SettingsDefaultsManager.loadFromFile(settingsPath, false) as unknown as Record<string, unknown>),
    );
    if (!validation.valid) {
      res.status(400).json({
        success: false,
        error: validation.error
      });
      return;
    }

    const settingKeys = [
      'MEMINDEX_MODEL',
      'MEMINDEX_CONTEXT_OBSERVATIONS',
      'MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES',
      'MEMINDEX_WORKER_HOST',
      'MEMINDEX_PROVIDER',
      'MEMINDEX_PROVIDER_BY_SOURCE',
      'MEMINDEX_OBSERVER_ENABLED',
      'MEMINDEX_DISABLE_SUMMARY',
      'MEMINDEX_CODEX_MODEL',
      'MEMINDEX_CODEX_REASONING_EFFORT',
      'MEMINDEX_CLAUDE_AUTH_METHOD',
      'MEMINDEX_GEMINI_API_KEY',
      'MEMINDEX_GEMINI_API_KEYS',
      'MEMINDEX_GEMINI_MODEL',
      'MEMINDEX_GEMINI_RATE_LIMITING_ENABLED',
      'MEMINDEX_OPENROUTER_API_KEY',
      'MEMINDEX_OPENROUTER_API_KEYS',
      'MEMINDEX_OPENROUTER_MODEL',
      'MEMINDEX_OPENROUTER_SITE_URL',
      'MEMINDEX_OPENROUTER_APP_NAME',
      'MEMINDEX_OPENAI_COMPAT_MODEL',
      'MEMINDEX_OPENROUTER_REASONING_EFFORT',
      'MEMINDEX_OBSERVER_CONTEXT_WINDOW',
      'MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS',
      'MEMINDEX_QUOTA_FALLBACK_PROVIDER',
      'MEMINDEX_QUOTA_FALLBACK_MODEL',
      'MEMINDEX_DATA_DIR',
      'MEMINDEX_LOG_LEVEL',
      'MEMINDEX_PYTHON_VERSION',
      'MEMINDEX_CLAUDE_CONFIG_DIR',
      'MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR',
      'MEMINDEX_CONTEXT_SHOW_READ_TOKENS',
      'MEMINDEX_CONTEXT_SHOW_WORK_TOKENS',
      'MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT',
      'MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT',
      'MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT',
      'MEMINDEX_CONTEXT_OBSERVATION_TYPES',
      'MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS',
      'MEMINDEX_CONTEXT_FULL_COUNT',
      'MEMINDEX_CONTEXT_FULL_FIELD',
      'MEMINDEX_CONTEXT_SESSION_COUNT',
      'MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY',
      'MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE',
      'MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED',
      'MEMINDEX_WELCOME_HINT_ENABLED',
      'MEMINDEX_FILE_READ_GATE_ENABLED',
      'MEMINDEX_ENDLESS_MODE_ENABLED',
      'MEMINDEX_CONTEXT_MAIN_AGENT_ONLY',
      'MEMINDEX_BRANCH_MEMORY_ENABLED',
      'MEMINDEX_BRANCH_ACTIVE_DAYS',
      'MEMINDEX_SEND_BRANCH_TO_HOSTING',
      'MEMINDEX_FOLDER_CLAUDEMD_ENABLED',
    ];

    const result = updateSettingsDocument(settingsPath, {}, SettingsDefaultsManager.getAllDefaults(), target => {
      Object.assign(target, withLegacySettingKeys(target));
      for (const key of settingKeys) {
        if (FILE_ONLY_SETTING_KEYS.has(key)) continue;
        if (posted[key] === undefined) continue;
        if (SECRET_SETTING_KEYS.has(key) && isUnchangedMaskedSecret(posted[key], target[key], key)) continue;
        target[key] = posted[key];
      }

      if (typeof target.CLAUDE_CODE_PATH === 'string' && target.CLAUDE_CODE_PATH) {
        target.CLAUDE_CODE_PATH = expandTilde(target.CLAUDE_CODE_PATH);
      }
    });
    if (result.status === 'refused') {
      logger.error('HTTP', 'Failed to persist settings file', { settingsPath }, result.error instanceof Error ? result.error : new Error(String(result.error)));
      res.status(500).json({ success: false, error: `Settings file could not be updated. Repair or restore ${settingsPath}.` });
      return;
    }

    clearPortCache();
    noteUserSettingsSaved();
    emitContextInvalidation('all', 'settings');

    logger.info('WORKER', 'Settings updated');
    res.json({ success: true, message: 'Settings updated successfully' });
  });

  private handleGetMcpStatus = this.wrapHandler((req: Request, res: Response): void => {
    const enabled = this.isMcpEnabled();
    res.json({ enabled });
  });

  private handleToggleMcp = this.wrapHandler((req: Request, res: Response): void => {
    const { enabled } = req.body as z.infer<typeof toggleMcpSchema>;

    this.toggleMcp(enabled);
    res.json({ success: true, enabled: this.isMcpEnabled() });
  });

  private validateSettings(settings: any): { valid: boolean; error?: string } {
    for (const key of ['MEMINDEX_CODEX_MODEL', 'MEMINDEX_CODEX_REASONING_EFFORT'] as const) {
      if (settings[key] !== undefined && typeof settings[key] !== 'string') {
        return { valid: false, error: `${key} must be a string` };
      }
    }

    const codexEffort = settings.MEMINDEX_CODEX_REASONING_EFFORT;
    if (typeof codexEffort === 'string' && codexEffort.trim() && !isCodexReasoningEffort(codexEffort.trim())) {
      return {
        valid: false,
        error: `MEMINDEX_CODEX_REASONING_EFFORT must be empty (Codex's default) or one of: ${CODEX_REASONING_EFFORTS.join(', ')}`,
      };
    }

    if (settings.MEMINDEX_PROVIDER) {
    const validProviders = ['claude', 'gemini', 'openrouter', 'codex', 'openai-compatible'];
    if (!validProviders.includes(settings.MEMINDEX_PROVIDER)) {
      return { valid: false, error: 'MEMINDEX_PROVIDER must be "claude", "gemini", "openrouter", "codex", or "openai-compatible"' };
      }
    }

    if (settings.MEMINDEX_PROVIDER_BY_SOURCE !== undefined) {
      const parsed = parseProviderBySource(settings.MEMINDEX_PROVIDER_BY_SOURCE);
      if (!parsed.ok) return { valid: false, error: parsed.error };
    }

    for (const key of ['MEMINDEX_OBSERVER_ENABLED', 'MEMINDEX_DISABLE_SUMMARY'] as const) {
      const value = settings[key];
      if (value !== undefined && !['true', 'false'].includes(String(value))) {
        return { valid: false, error: `${key} must be "true" or "false"` };
      }
    }

    if (settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER) {
      if (!(QUOTA_FALLBACK_OPTIONS as readonly string[]).includes(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER)) {
        return { valid: false, error: 'MEMINDEX_QUOTA_FALLBACK_PROVIDER must be empty (default) or one of: ' + QUOTA_FALLBACK_OPTIONS.join(', ') };
      }
    }

    if (settings.MEMINDEX_CLAUDE_AUTH_METHOD) {
      const validClaudeAuthMethods = ['subscription', 'api-key', 'gateway', 'cli'];
      if (!validClaudeAuthMethods.includes(settings.MEMINDEX_CLAUDE_AUTH_METHOD)) {
        return { valid: false, error: 'MEMINDEX_CLAUDE_AUTH_METHOD must be "subscription", "api-key", "gateway", or "cli"' };
      }
    }

    if (settings.MEMINDEX_GEMINI_MODEL) {
      const validGeminiModels = ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-3.5-flash', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview'];
      if (!validGeminiModels.includes(settings.MEMINDEX_GEMINI_MODEL)) {
        return { valid: false, error: 'MEMINDEX_GEMINI_MODEL must be one of: gemini-flash-latest, gemini-flash-lite-latest, gemini-3.5-flash, gemini-3.1-flash-lite, gemini-3-flash-preview' };
      }
    }

    if (settings.MEMINDEX_CONTEXT_OBSERVATIONS !== undefined) {
      const obsCount = parseContextCountValue(settings.MEMINDEX_CONTEXT_OBSERVATIONS);
      if (obsCount === undefined || obsCount < 0 || obsCount > 200) {
        return { valid: false, error: 'MEMINDEX_CONTEXT_OBSERVATIONS must be between 0 and 200' };
      }
    }

    if (settings.MEMINDEX_OBSERVER_CONTEXT_WINDOW) {
      const raw = String(settings.MEMINDEX_OBSERVER_CONTEXT_WINDOW).trim();
      if (!/^\d+$/.test(raw) || Number(raw) < MIN_CONTEXT_WINDOW_TOKENS) {
        return { valid: false, error: `MEMINDEX_OBSERVER_CONTEXT_WINDOW must be empty (automatic) or a whole number of tokens, at least ${MIN_CONTEXT_WINDOW_TOKENS}` };
      }
    }

    if (settings.MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS !== undefined) {
      const raw = String(settings.MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS).trim();
      const { min, max } = OBSERVER_MAX_OUTPUT_TOKENS_BOUNDS;
      if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
        return { valid: false, error: `MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS must be a whole number of tokens between ${min} and ${max}` };
      }
    }

    if (settings.MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES !== undefined
      && !['true', 'false'].includes(settings.MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES)) {
      return { valid: false, error: 'MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES must be "true" or "false"' };
    }

    if (settings.MEMINDEX_WORKER_PORT) {
      const port = parseInt(settings.MEMINDEX_WORKER_PORT, 10);
      if (isNaN(port) || port < 1024 || port > 65535) {
        return { valid: false, error: 'MEMINDEX_WORKER_PORT must be between 1024 and 65535' };
      }
    }

    if (settings.MEMINDEX_WORKER_HOST) {
      const host = settings.MEMINDEX_WORKER_HOST;
      const validHostPattern = /^(127\.0\.0\.1|0\.0\.0\.0|::1|::|localhost)$/;
      if (!validHostPattern.test(host)) {
        return { valid: false, error: 'MEMINDEX_WORKER_HOST must be a loopback address (127.0.0.1, ::1, localhost) or a bind-all address (0.0.0.0, ::) for Observation TV / Docker' };
      }
    }

    if (settings.MEMINDEX_LOG_LEVEL) {
      const validLevels = ['DEBUG', 'INFO', 'WARN', 'ERROR', 'SILENT'];
      if (!validLevels.includes(settings.MEMINDEX_LOG_LEVEL.toUpperCase())) {
        return { valid: false, error: 'MEMINDEX_LOG_LEVEL must be one of: DEBUG, INFO, WARN, ERROR, SILENT' };
      }
    }

    if (settings.MEMINDEX_PYTHON_VERSION) {
      const pythonVersionRegex = /^3\.\d{1,2}$/;
      if (!pythonVersionRegex.test(settings.MEMINDEX_PYTHON_VERSION)) {
        return { valid: false, error: 'MEMINDEX_PYTHON_VERSION must be in format "3.X" or "3.XX" (e.g., "3.13")' };
      }
    }

    if (settings.MEMINDEX_CLAUDE_CONFIG_DIR !== undefined && settings.MEMINDEX_CLAUDE_CONFIG_DIR !== '') {
      if (typeof settings.MEMINDEX_CLAUDE_CONFIG_DIR !== 'string' || !settings.MEMINDEX_CLAUDE_CONFIG_DIR.trim()) {
        return { valid: false, error: 'MEMINDEX_CLAUDE_CONFIG_DIR must be a non-empty path string, or "" to use the default' };
      }
    }

    if (
      settings.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR !== undefined &&
      settings.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR !== ''
    ) {
      if (typeof settings.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR !== 'string' || !settings.MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR.trim()) {
        return { valid: false, error: 'MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR must be a non-empty path string, or "" to keep transcripts beside the credential profile' };
      }
    }

    const booleanSettings = [
      'MEMINDEX_CONTEXT_SHOW_READ_TOKENS',
      'MEMINDEX_CONTEXT_SHOW_WORK_TOKENS',
      'MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT',
      'MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT',
      'MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT',
      'MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY',
      'MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE',
      'MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED',
      'MEMINDEX_WELCOME_HINT_ENABLED',
      'MEMINDEX_FILE_READ_GATE_ENABLED',
      'MEMINDEX_ENDLESS_MODE_ENABLED',
      'MEMINDEX_CONTEXT_MAIN_AGENT_ONLY',
      'MEMINDEX_BRANCH_MEMORY_ENABLED',
      'MEMINDEX_SEND_BRANCH_TO_HOSTING',
    ];

    for (const key of booleanSettings) {
      if (settings[key] !== undefined && !['true', 'false'].includes(settings[key])) {
        return { valid: false, error: `${key} must be "true" or "false"` };
      }
    }

    if (settings.MEMINDEX_CONTEXT_FULL_COUNT !== undefined) {
      const count = parseContextCountValue(settings.MEMINDEX_CONTEXT_FULL_COUNT);
      if (count === undefined || count < 0 || count > 20) {
        return { valid: false, error: 'MEMINDEX_CONTEXT_FULL_COUNT must be between 0 and 20' };
      }
    }

    if (settings.MEMINDEX_CONTEXT_SESSION_COUNT !== undefined) {
      const count = parseContextCountValue(settings.MEMINDEX_CONTEXT_SESSION_COUNT);
      if (count === undefined || count < 0 || count > 50) {
        return { valid: false, error: 'MEMINDEX_CONTEXT_SESSION_COUNT must be between 0 and 50' };
      }
    }

    if (settings.MEMINDEX_CONTEXT_FULL_FIELD) {
      if (!['narrative', 'facts'].includes(settings.MEMINDEX_CONTEXT_FULL_FIELD)) {
        return { valid: false, error: 'MEMINDEX_CONTEXT_FULL_FIELD must be "narrative" or "facts"' };
      }
    }

    if (settings.MEMINDEX_OPENROUTER_REASONING_EFFORT
      && !parseOpenRouterReasoningEffort(settings.MEMINDEX_OPENROUTER_REASONING_EFFORT)) {
      return { valid: false, error: `MEMINDEX_OPENROUTER_REASONING_EFFORT must be empty or one of: ${OPENROUTER_REASONING_EFFORTS.join(', ')}` };
    }

    if (settings.MEMINDEX_OPENROUTER_SITE_URL) {
      try {
        new URL(settings.MEMINDEX_OPENROUTER_SITE_URL);
      } catch (error) {
        logger.debug('SETTINGS', 'Invalid URL format', { url: settings.MEMINDEX_OPENROUTER_SITE_URL, error: error instanceof Error ? error.message : String(error) });
        return { valid: false, error: 'MEMINDEX_OPENROUTER_SITE_URL must be a valid URL' };
      }
    }

    if (settings.MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE) {
      const batch = parseInt(settings.MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE, 10);
      if (isNaN(batch) || batch < 1 || batch > 500) {
        return { valid: false, error: 'MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE must be between 1 and 500' };
      }
    }

    if (settings.MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS) {
      const timeoutMs = parseInt(settings.MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS, 10);
      if (isNaN(timeoutMs) || timeoutMs < 5000 || timeoutMs > 180000) {
        return { valid: false, error: 'MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS must be between 5000 and 180000' };
      }
    }

    return { valid: true };
  }

  // Installed plugin: the worker bundle runs from <pluginRoot>/scripts, so the
  // package root is the plugin root and holds .mcp.json. Repo checkout: plugin/.
  // Same layout resolution as ViewerRoutes' UI assets.
  private mcpConfigDir(): string {
    const packageRoot = getPackageRoot();
    const candidates = [packageRoot, path.join(packageRoot, 'plugin')];
    return candidates.find(dir =>
      existsSync(path.join(dir, '.mcp.json')) || existsSync(path.join(dir, '.mcp.json.disabled'))
    ) ?? candidates[0];
  }

  private isMcpEnabled(): boolean {
    return existsSync(path.join(this.mcpConfigDir(), '.mcp.json'));
  }

  private toggleMcp(enabled: boolean): void {
    const mcpDir = this.mcpConfigDir();
    const mcpPath = path.join(mcpDir, '.mcp.json');
    const mcpDisabledPath = path.join(mcpDir, '.mcp.json.disabled');

    if (enabled && existsSync(mcpDisabledPath)) {
      renameSync(mcpDisabledPath, mcpPath);
      logger.info('WORKER', 'MCP search server enabled');
    } else if (!enabled && existsSync(mcpPath)) {
      renameSync(mcpPath, mcpDisabledPath);
      logger.info('WORKER', 'MCP search server disabled');
    } else {
      logger.debug('WORKER', 'MCP toggle no-op (already in desired state)', { enabled });
    }
  }

}
