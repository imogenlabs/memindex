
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
import { isHttpUrl } from '../../../../shared/openrouter-base-url.js';
import { parseContextCountValue } from '../../../../shared/context-count.js';
import { OPENROUTER_REASONING_EFFORTS, parseOpenRouterReasoningEffort } from '../../OpenRouterProvider.js';
import { CODEX_REASONING_EFFORTS, isCodexReasoningEffort } from '../../CodexProvider.js';
import { emitContextInvalidation, noteUserSettingsSaved } from '../../../../shared/context-invalidation.js';

const toggleMcpSchema = z.object({
  enabled: z.boolean(),
}).passthrough();

const updateSettingsSchema = z.object({}).passthrough();

const SECRET_SETTING_KEYS = new Set([
  'MEMINDEX_GEMINI_API_KEY',
  'MEMINDEX_GEMINI_API_KEYS',
  'MEMINDEX_OPENROUTER_API_KEY',
  'MEMINDEX_OPENROUTER_API_KEYS',
  'MEMINDEX_OPENAI_COMPAT_API_KEY',
  'MEMINDEX_OPENAI_COMPAT_API_KEYS',
  'MEMINDEX_CHROMA_API_KEY',
  'MEMINDEX_CLOUD_SYNC_TOKEN',
  'MEMINDEX_SERVER_API_KEY',
  'MEMINDEX_SERVER_BETA_API_KEY',
  'MEMINDEX_TV_TOKEN',
  'MEMINDEX_JIRA_API_TOKEN',
  'MEMINDEX_REDIS_URL',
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

const FILE_ONLY_SETTING_KEYS = new Set([
  'MEMINDEX_DATA_DIR',
  'MEMINDEX_WORKER_HOST',
  'CLAUDE_CODE_PATH',
  'MEMINDEX_CODEX_PATH',
  'MEMINDEX_CHROMA_UVX_PATH',
]);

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

export class SettingsRoutes extends BaseRouteHandler {
  constructor(
    private settingsManager: SettingsManager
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
      'MEMINDEX_WORKER_PORT',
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
      'MEMINDEX_OPENROUTER_BASE_URL',
      'MEMINDEX_OPENROUTER_MODEL',
      'MEMINDEX_OPENROUTER_SITE_URL',
      'MEMINDEX_OPENROUTER_APP_NAME',
      'MEMINDEX_OPENAI_COMPAT_PRESET',
      'MEMINDEX_OPENAI_COMPAT_BASE_URL',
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
      const validFallbacks = ['claude', 'gemini', 'openrouter', 'openai-compatible', 'off'];
      if (!validFallbacks.includes(settings.MEMINDEX_QUOTA_FALLBACK_PROVIDER)) {
        return { valid: false, error: 'MEMINDEX_QUOTA_FALLBACK_PROVIDER must be "claude" (or empty, the default), "gemini", "openrouter", "openai-compatible", or "off"' };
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

    if (settings.MEMINDEX_OPENROUTER_BASE_URL) {
      if (!isHttpUrl(settings.MEMINDEX_OPENROUTER_BASE_URL)) {
        logger.debug('SETTINGS', 'Invalid OpenRouter base URL protocol', { url: settings.MEMINDEX_OPENROUTER_BASE_URL });
        return { valid: false, error: 'MEMINDEX_OPENROUTER_BASE_URL must be an HTTP(S) URL' };
      }
    }

    if (settings.MEMINDEX_OPENAI_COMPAT_BASE_URL && !isHttpUrl(settings.MEMINDEX_OPENAI_COMPAT_BASE_URL)) {
      return { valid: false, error: 'MEMINDEX_OPENAI_COMPAT_BASE_URL must be an HTTP(S) URL' };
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
