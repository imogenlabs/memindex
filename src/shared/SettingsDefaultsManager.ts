
import { readFileSync, existsSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { homedir } from 'os';
import { HOOK_TIMEOUTS, defaultSessionInitRequestTimeoutMs, getTimeout } from './hook-constants.js';
import { parseJsonWithBom, writeJsonFileAtomic } from './atomic-json.js';
import { isOpenRouterApiUrl } from './openrouter-base-url.js';
import { withLegacySettingKeys } from './env-compat.js';
import { settingsTarget, withoutStaleRootCopies } from './settings-document.js';

const RETIRED_OPENROUTER_DEFAULT_MODELS: ReadonlySet<string> = new Set([
  'xiaomi/mimo-v2-flash:free',
]);

function coercePersistedSettingValue(value: unknown): unknown {
  return typeof value === 'boolean' ? String(value) : value;
}

function hasRetiredOpenRouterDefault(flatSettings: Record<string, any>): boolean {
  const model = flatSettings.MEMINDEX_OPENROUTER_MODEL;
  if (typeof model !== 'string' || !RETIRED_OPENROUTER_DEFAULT_MODELS.has(model.trim())) {
    return false;
  }
  const baseUrl = typeof flatSettings.MEMINDEX_OPENROUTER_BASE_URL === 'string'
    ? flatSettings.MEMINDEX_OPENROUTER_BASE_URL.trim()
    : '';
  return baseUrl === '' || isOpenRouterApiUrl(baseUrl);
}

export const DEFAULT_LLM_TIMEOUT_MS = 180_000;

interface RaisedDeadlineDefault {
  key: 'MEMINDEX_LLM_TIMEOUT_MS' | 'MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS';
  legacy: string;
  markerTag: string;
}

const RAISED_DEADLINE_DEFAULTS: readonly RaisedDeadlineDefault[] = [
  { key: 'MEMINDEX_LLM_TIMEOUT_MS', legacy: '30000', markerTag: 'llm-timeout-migrated-v1' },
  { key: 'MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS', legacy: '30000', markerTag: 'field-optimize-timeout-migrated-v1' },
];

function raisedDefaultMarkerPath(settingsPath: string, raised: RaisedDeadlineDefault): string {
  return join(dirname(settingsPath), `.${basename(settingsPath)}.${raised.markerTag}`);
}

function markRaisedDefaultDone(settingsPath: string, raised: RaisedDeadlineDefault): void {
  try {
    writeFileSync(raisedDefaultMarkerPath(settingsPath, raised), new Date().toISOString(), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch {
  }
}

const raisedDefaultFailuresReported = new Set<string>();

export interface SettingsDefaults {
  MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED: string;
  MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: string;
  MEMINDEX_MEMORY_WATCH_ROOTS: string;
  MEMINDEX_MODEL: string;
  MEMINDEX_CONTEXT_OBSERVATIONS: string;
  MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: string;
  MEMINDEX_WORKER_PORT: string;
  MEMINDEX_WORKER_HOST: string;
  MEMINDEX_ALLOWED_ORIGINS: string;
  MEMINDEX_PUBLIC_URL: string;
  MEMINDEX_API_TIMEOUT_MS: string;
  MEMINDEX_SESSION_INIT_TIMEOUT_MS: string;
  MEMINDEX_IDLE_EXIT_SEC: string;
  MEMINDEX_SKIP_TOOLS: string;
  MEMINDEX_SKIP_BASH_PATTERNS: string;
  MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS: string;
  MEMINDEX_SKIP_AGENT_TYPES: string;
  MEMINDEX_CAPTURE_ADVISOR_CALLS: string;
  MEMINDEX_PROVIDER: string;
  MEMINDEX_CODEX_MODEL: string;
  MEMINDEX_CODEX_PATH: string;
  MEMINDEX_CODEX_REASONING_EFFORT: string;
  MEMINDEX_CODEX_MAX_CONCURRENT_AGENTS: string;
  MEMINDEX_CODEX_OBSERVATION_BATCH_SIZE: string;
  MEMINDEX_CODEX_OBSERVATION_BATCH_MAX_CHARS: string;
  MEMINDEX_CLAUDE_AUTH_METHOD: string;  
  MEMINDEX_GEMINI_API_KEY: string;
  MEMINDEX_GEMINI_API_KEYS: string;
  MEMINDEX_GEMINI_MODEL: string;
  MEMINDEX_GEMINI_RATE_LIMITING_ENABLED: string;
  MEMINDEX_OPENROUTER_API_KEY: string;
  MEMINDEX_OPENROUTER_API_KEYS: string;
  MEMINDEX_OPENROUTER_MODEL: string;
  MEMINDEX_OPENROUTER_BASE_URL: string;
  MEMINDEX_OPENROUTER_TEMPERATURE: string;
  MEMINDEX_OPENROUTER_SITE_URL: string;
  MEMINDEX_OPENROUTER_APP_NAME: string;
  MEMINDEX_OPENROUTER_EXTRA_BODY: string;
  MEMINDEX_OPENROUTER_REASONING_EFFORT: string;
  MEMINDEX_OPENAI_COMPAT_PRESET: string;
  MEMINDEX_OPENAI_COMPAT_API_KEY: string;
  MEMINDEX_OPENAI_COMPAT_API_KEYS: string;
  MEMINDEX_OPENAI_COMPAT_BASE_URL: string;
  MEMINDEX_OPENAI_COMPAT_MODEL: string;
  MEMINDEX_QUOTA_FALLBACK_PROVIDER: string;
  MEMINDEX_QUOTA_FALLBACK_MODEL: string;
  MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR: string;
  MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY: string;
  MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS: string;
  MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET: string;
  MEMINDEX_QUOTA_THRESHOLD_OVERAGE: string;
  MEMINDEX_DATA_DIR: string;
  MEMINDEX_SNAPSHOT_ENABLED: string;
  MEMINDEX_SNAPSHOT_INTERVAL_HOURS: string;
  MEMINDEX_SNAPSHOT_KEEP: string;
  MEMINDEX_LOG_LEVEL: string;
  MEMINDEX_PYTHON_VERSION: string;
  CLAUDE_CODE_PATH: string;
  MEMINDEX_CLAUDE_CONFIG_DIR: string;
  MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR: string;
  MEMINDEX_MODE: string;
  MEMINDEX_CONTEXT_SHOW_READ_TOKENS: string;
  MEMINDEX_CONTEXT_SHOW_WORK_TOKENS: string;
  MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT: string;
  MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT: string;
  MEMINDEX_CONTEXT_OBSERVATION_TYPES: string;
  MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS: string;
  MEMINDEX_CONTEXT_FULL_COUNT: string;
  MEMINDEX_CONTEXT_FULL_FIELD: string;
  MEMINDEX_CONTEXT_SESSION_COUNT: string;
  MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY: string;
  MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE: string;
  MEMINDEX_CONTEXT_MAIN_AGENT_ONLY: string;
  MEMINDEX_REINFORCE_ALPHA: string;
  MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: string;
  MEMINDEX_WELCOME_HINT_ENABLED: string;
  MEMINDEX_WORK_STATE_ENABLED: string;
  MEMINDEX_FILE_READ_GATE_ENABLED: string;
  MEMINDEX_ENDLESS_MODE_ENABLED: string;
  MEMINDEX_FOLDER_CLAUDEMD_ENABLED: string;
  MEMINDEX_FOLDER_USE_LOCAL_MD: string;  
  MEMINDEX_TRANSCRIPTS_ENABLED: string;  
  MEMINDEX_TRANSCRIPTS_CONFIG_PATH: string;  
  MEMINDEX_CODEX_TRANSCRIPT_INGESTION: string;
  MEMINDEX_CODEX_SUBAGENT_INGESTION: string;
  MEMINDEX_MAX_CONCURRENT_AGENTS: string;  
  MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS: string;
  MEMINDEX_OBSERVER_CONTEXT_WINDOW: string;
  MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS: string;
  MEMINDEX_OBSERVE_BARE_PROMPTS: string;
  MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD: string;
  MEMINDEX_REDACT_ENABLED: string;
  MEMINDEX_REDACT_DISABLED_BUILTINS: string;
  MEMINDEX_REDACT_CUSTOM_PATTERNS: string;
  MEMINDEX_REDACT_LOG_MATCHES: string;
  MEMINDEX_EXCLUDED_PROJECTS: string;
  MEMINDEX_PROJECT_ENVIRONMENTS: string;
  MEMINDEX_FOLDER_MD_EXCLUDE: string;
  MEMINDEX_FOLDER_MD_SKELETON_DENYLIST: string;
  MEMINDEX_SEMANTIC_INJECT: string;        
  MEMINDEX_SEMANTIC_INJECT_LIMIT: string;  
  MEMINDEX_SEMANTIC_INJECT_FORMAT: string;
  MEMINDEX_TIER_ROUTING_ENABLED: string;
  MEMINDEX_TIER_SIMPLE_MODEL: string;
  MEMINDEX_TIER_SUMMARY_MODEL: string;
  MEMINDEX_TIER_FAST_MODEL: string;
  MEMINDEX_TIER_SMART_MODEL: string;
  MEMINDEX_CHROMA_ENABLED: string;   
  MEMINDEX_CHROMA_MODE: string;      
  MEMINDEX_CHROMA_HOST: string;
  MEMINDEX_CHROMA_PORT: string;
  MEMINDEX_CHROMA_SSL: string;
  MEMINDEX_CHROMA_API_KEY: string;
  MEMINDEX_CHROMA_TENANT: string;
  MEMINDEX_CHROMA_DATABASE: string;
  MEMINDEX_CHROMA_PREWARM_TIMEOUT_MS: string;
  MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS: string;
  MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS: string;
  MEMINDEX_CHROMA_MEMORY_LIMIT_MB: string;
  MEMINDEX_CHROMA_EMBEDDING_FUNCTION: string;
  MEMINDEX_CHROMA_UVX_PATH: string;
  MEMINDEX_SEARCH_RECENCY_DAYS: string;
  MEMINDEX_HOSTING_OFFER: string;
  MEMINDEX_LLM_TIMEOUT_MS: string;
  MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS: string;
  MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: string;
  MEMINDEX_TV_TOKEN: string;
  MEMINDEX_GROK_BOT_AWARENESS_ENABLED: string;
  MEMINDEX_GROK_BOT_AWARENESS_AGENT_IDS: string;
  MEMINDEX_GROK_BOT_AWARENESS_TRIGGER_TYPES: string;
  MEMINDEX_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS: string;
  MEMINDEX_GROK_BOT_INJECT_ENABLED: string;
  MEMINDEX_GROK_BOT_INJECT_AGENT_IDS: string;
  MEMINDEX_GROK_BOT_INJECT_TIER: string;
  MEMINDEX_GROK_BOT_INJECT_WINDOW: string;
  MEMINDEX_GROK_BOT_INJECT_FALLBACK: string;
  MEMINDEX_GROK_BOT_INJECT_PLATFORM_SOURCE: string;
  MEMINDEX_GROK_BOT_INJECT_PROJECTS_BY_AGENT: string;
  MEMINDEX_GROK_BOT_INJECT_MAX_LINE_CHARS: string;
  MEMINDEX_GROK_BOT_INJECT_DEBOUNCE_MS: string;
  MEMINDEX_GROK_BOT_INJECT_STANDING_LINE: string;
  MEMINDEX_CCS_ALIGN_ENABLED: string;
  MEMINDEX_CCS_ALIGN_VIEWER_IDS: string;
  MEMINDEX_CCS_ALIGN_TRIGGER_TYPES: string;
  MEMINDEX_CCS_ALIGN_PATCH_SHADOWS: string;
  MEMINDEX_QUEUE_ENGINE: string;
  MEMINDEX_REDIS_URL: string;
  MEMINDEX_REDIS_HOST: string;
  MEMINDEX_REDIS_PORT: string;
  MEMINDEX_REDIS_MODE: string;
  MEMINDEX_QUEUE_REDIS_PREFIX: string;
  MEMINDEX_AUTH_MODE: string;
  MEMINDEX_RUNTIME: string;
  MEMINDEX_SERVER_URL: string;
  MEMINDEX_SERVER_API_KEY: string;
  MEMINDEX_SERVER_PROJECT_ID: string;
  MEMINDEX_SERVER_BETA_URL: string;
  MEMINDEX_SERVER_BETA_API_KEY: string;
  MEMINDEX_SERVER_BETA_PROJECT_ID: string;
  MEMINDEX_DEDUP_ENABLED: string;
  MEMINDEX_DEDUP_COSINE_THRESHOLD: string;
  MEMINDEX_DEDUP_IDF_VETO_DF: string;
  MEMINDEX_DEDUP_MIN_SHARED_TOKENS: string;
  MEMINDEX_DEDUP_MIN_PROJECT_DOCS: string;
  MEMINDEX_DEDUP_MAX_SCAN: string;
  MEMINDEX_DEDUP_MAX_BACKFILL_ROWS: string;
  MEMINDEX_TOOL_USES_RETENTION_DAYS: string;
  MEMINDEX_WORKER_AUTOSTART: string;
  MEMINDEX_PROJECT_NAME_SOURCE: string;
}

export class SettingsDefaultsManager {
  private static readonly DEFAULTS: SettingsDefaults = {
    MEMINDEX_MEMORY_SEARCH_HOOK_ENABLED: 'true',
    MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: 'true',
    MEMINDEX_MEMORY_WATCH_ROOTS: '',
    MEMINDEX_MODEL: 'claude-haiku-4-5-20251001',
    MEMINDEX_CONTEXT_OBSERVATIONS: '50',
    MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: 'false',
    MEMINDEX_WORKER_PORT: String(38700 + ((process.getuid?.() ?? 77) % 100)),
    MEMINDEX_WORKER_HOST: '127.0.0.1',
    MEMINDEX_ALLOWED_ORIGINS: '',
    MEMINDEX_PUBLIC_URL: '',
    MEMINDEX_API_TIMEOUT_MS: String(getTimeout(HOOK_TIMEOUTS.API_REQUEST)),
    MEMINDEX_SESSION_INIT_TIMEOUT_MS: String(defaultSessionInitRequestTimeoutMs()),
    MEMINDEX_IDLE_EXIT_SEC: '0',
    MEMINDEX_SKIP_TOOLS: 'ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion',
    MEMINDEX_SKIP_BASH_PATTERNS: '',
    MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS: 'false',
    MEMINDEX_SKIP_AGENT_TYPES: '',
    MEMINDEX_CAPTURE_ADVISOR_CALLS: 'false',
    MEMINDEX_PROVIDER: 'claude',
    MEMINDEX_CODEX_MODEL: '',
    MEMINDEX_CODEX_PATH: 'codex',
    MEMINDEX_CODEX_REASONING_EFFORT: 'low',
    MEMINDEX_CODEX_MAX_CONCURRENT_AGENTS: '2',
    MEMINDEX_CODEX_OBSERVATION_BATCH_SIZE: '8',
    MEMINDEX_CODEX_OBSERVATION_BATCH_MAX_CHARS: '32000',
    MEMINDEX_CLAUDE_AUTH_METHOD: 'subscription',
    MEMINDEX_GEMINI_API_KEY: '',
    MEMINDEX_GEMINI_API_KEYS: '',
    MEMINDEX_GEMINI_MODEL: 'gemini-flash-latest',
    MEMINDEX_GEMINI_RATE_LIMITING_ENABLED: 'true',
    MEMINDEX_OPENROUTER_API_KEY: '',
    MEMINDEX_OPENROUTER_API_KEYS: '',
    MEMINDEX_OPENROUTER_MODEL: 'cohere/north-mini-code:free',
    MEMINDEX_OPENROUTER_BASE_URL: '',
    MEMINDEX_OPENROUTER_TEMPERATURE: '',
    MEMINDEX_OPENROUTER_SITE_URL: '',
    MEMINDEX_OPENROUTER_APP_NAME: 'memindex',
    MEMINDEX_OPENROUTER_EXTRA_BODY: '',
    MEMINDEX_OPENROUTER_REASONING_EFFORT: '',
    MEMINDEX_OPENAI_COMPAT_PRESET: '',
    MEMINDEX_OPENAI_COMPAT_API_KEY: '',
    MEMINDEX_OPENAI_COMPAT_API_KEYS: '',
    MEMINDEX_OPENAI_COMPAT_BASE_URL: '',
    MEMINDEX_OPENAI_COMPAT_MODEL: '',
    MEMINDEX_QUOTA_FALLBACK_PROVIDER: 'claude',
    MEMINDEX_QUOTA_FALLBACK_MODEL: '',
    MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR: '0.95',
    MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY: '0.93',
    MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS: '0.93',
    MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET: '0.92',
    MEMINDEX_QUOTA_THRESHOLD_OVERAGE: '0.95',
    MEMINDEX_DATA_DIR: join(homedir(), '.memindex'),
    MEMINDEX_SNAPSHOT_ENABLED: 'true',
    MEMINDEX_SNAPSHOT_INTERVAL_HOURS: '24',
    MEMINDEX_SNAPSHOT_KEEP: '7',
    MEMINDEX_LOG_LEVEL: 'INFO',
    MEMINDEX_PYTHON_VERSION: '3.13',
    CLAUDE_CODE_PATH: '',
    MEMINDEX_CLAUDE_CONFIG_DIR: '',
    MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR: '',
    MEMINDEX_MODE: 'code',
    MEMINDEX_CONTEXT_SHOW_READ_TOKENS: 'false',
    MEMINDEX_CONTEXT_SHOW_WORK_TOKENS: 'false',
    MEMINDEX_CONTEXT_SHOW_SAVINGS_AMOUNT: 'false',
    MEMINDEX_CONTEXT_SHOW_SAVINGS_PERCENT: 'true',
    MEMINDEX_CONTEXT_OBSERVATION_TYPES: '',
    MEMINDEX_CONTEXT_OBSERVATION_CONCEPTS: '',
    MEMINDEX_CONTEXT_FULL_COUNT: '0',
    MEMINDEX_CONTEXT_FULL_FIELD: 'narrative',
    MEMINDEX_CONTEXT_SESSION_COUNT: '10',
    MEMINDEX_CONTEXT_SHOW_LAST_SUMMARY: 'true',
    MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE: 'false',
    MEMINDEX_CONTEXT_MAIN_AGENT_ONLY: 'true',
    MEMINDEX_REINFORCE_ALPHA: '0',
    MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'true',
    MEMINDEX_WELCOME_HINT_ENABLED: 'true',
    MEMINDEX_WORK_STATE_ENABLED: 'true',
    MEMINDEX_FILE_READ_GATE_ENABLED: 'true',
    MEMINDEX_ENDLESS_MODE_ENABLED: 'true',
    MEMINDEX_FOLDER_CLAUDEMD_ENABLED: 'false',
    MEMINDEX_FOLDER_USE_LOCAL_MD: 'false',
    MEMINDEX_TRANSCRIPTS_ENABLED: 'true',
    MEMINDEX_TRANSCRIPTS_CONFIG_PATH: join(homedir(), '.memindex', 'transcript-watch.json'),
    MEMINDEX_CODEX_TRANSCRIPT_INGESTION: 'false',
    MEMINDEX_CODEX_SUBAGENT_INGESTION: 'false',
    MEMINDEX_MAX_CONCURRENT_AGENTS: '2',
    MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS: '400000',
    MEMINDEX_OBSERVER_CONTEXT_WINDOW: '',
    MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS: '4096',
    MEMINDEX_OBSERVE_BARE_PROMPTS: 'false',
    MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD: '3',
    MEMINDEX_REDACT_ENABLED: 'false',
    MEMINDEX_REDACT_DISABLED_BUILTINS: '',
    MEMINDEX_REDACT_CUSTOM_PATTERNS: '[]',
    MEMINDEX_REDACT_LOG_MATCHES: 'false',
    MEMINDEX_EXCLUDED_PROJECTS: '',
    MEMINDEX_PROJECT_ENVIRONMENTS: '[]',
    MEMINDEX_FOLDER_MD_EXCLUDE: '[]',
    MEMINDEX_FOLDER_MD_SKELETON_DENYLIST: '[]',
    MEMINDEX_SEMANTIC_INJECT: 'false',
    MEMINDEX_SEMANTIC_INJECT_LIMIT: '5',
    MEMINDEX_SEMANTIC_INJECT_FORMAT: 'narrative',
    MEMINDEX_TIER_ROUTING_ENABLED: 'true',
    MEMINDEX_TIER_SIMPLE_MODEL: 'haiku',
    MEMINDEX_TIER_SUMMARY_MODEL: '',
    MEMINDEX_TIER_FAST_MODEL: 'haiku',
    MEMINDEX_TIER_SMART_MODEL: 'sonnet',
    MEMINDEX_CHROMA_ENABLED: 'true',
    MEMINDEX_CHROMA_MODE: 'local',
    MEMINDEX_CHROMA_HOST: '127.0.0.1',
    MEMINDEX_CHROMA_PORT: '8000',
    MEMINDEX_CHROMA_SSL: 'false',
    MEMINDEX_CHROMA_API_KEY: '',
    MEMINDEX_CHROMA_TENANT: 'default_tenant',
    MEMINDEX_CHROMA_DATABASE: 'default_database',
    MEMINDEX_CHROMA_PREWARM_TIMEOUT_MS: '120000',
    MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS: '600000',
    MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS: '5000',
    MEMINDEX_CHROMA_MEMORY_LIMIT_MB: '2048',
    MEMINDEX_CHROMA_EMBEDDING_FUNCTION: 'default',
    MEMINDEX_CHROMA_UVX_PATH: '',
    MEMINDEX_SEARCH_RECENCY_DAYS: '90',
    MEMINDEX_HOSTING_OFFER: 'true',
    MEMINDEX_LLM_TIMEOUT_MS: String(DEFAULT_LLM_TIMEOUT_MS),
    MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS: '90000',
    MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: String(DEFAULT_LLM_TIMEOUT_MS),
    MEMINDEX_TV_TOKEN: '',
    MEMINDEX_GROK_BOT_AWARENESS_ENABLED: 'false',
    MEMINDEX_GROK_BOT_AWARENESS_AGENT_IDS: '',
    MEMINDEX_GROK_BOT_AWARENESS_TRIGGER_TYPES: 'decision,bugfix,security_alert,sensitive',
    MEMINDEX_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS: '',
    MEMINDEX_GROK_BOT_INJECT_ENABLED: 'false',
    MEMINDEX_GROK_BOT_INJECT_AGENT_IDS: '*',
    MEMINDEX_GROK_BOT_INJECT_TIER: 'episode',
    MEMINDEX_GROK_BOT_INJECT_WINDOW: '80',
    MEMINDEX_GROK_BOT_INJECT_FALLBACK: 'house',
    MEMINDEX_GROK_BOT_INJECT_PLATFORM_SOURCE: '',
    MEMINDEX_GROK_BOT_INJECT_PROJECTS_BY_AGENT: '',
    MEMINDEX_GROK_BOT_INJECT_MAX_LINE_CHARS: '160',
    MEMINDEX_GROK_BOT_INJECT_DEBOUNCE_MS: '1500',
    MEMINDEX_GROK_BOT_INJECT_STANDING_LINE: '',
    MEMINDEX_CCS_ALIGN_ENABLED: 'false',
    MEMINDEX_CCS_ALIGN_VIEWER_IDS: 'ccs-align',
    MEMINDEX_CCS_ALIGN_TRIGGER_TYPES: 'decision,bugfix,security_alert,sensitive',
    MEMINDEX_CCS_ALIGN_PATCH_SHADOWS: 'false',
    MEMINDEX_QUEUE_ENGINE: 'sqlite',
    MEMINDEX_REDIS_URL: '',
    MEMINDEX_REDIS_HOST: '127.0.0.1',
    MEMINDEX_REDIS_PORT: '6379',
    MEMINDEX_REDIS_MODE: 'external',
    MEMINDEX_QUEUE_REDIS_PREFIX: `memindex_${process.env.MEMINDEX_WORKER_PORT ?? String(38700 + ((process.getuid?.() ?? 77) % 100))}`,
    MEMINDEX_AUTH_MODE: 'api-key',
    MEMINDEX_RUNTIME: 'worker',
    MEMINDEX_SERVER_URL: `http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT ?? String(38877 + ((process.getuid?.() ?? 77) % 100))}`,
    MEMINDEX_SERVER_API_KEY: '',
    MEMINDEX_SERVER_PROJECT_ID: '',
    MEMINDEX_SERVER_BETA_URL: `http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT ?? String(38877 + ((process.getuid?.() ?? 77) % 100))}`,
    MEMINDEX_SERVER_BETA_API_KEY: '',
    MEMINDEX_SERVER_BETA_PROJECT_ID: '',
    MEMINDEX_DEDUP_ENABLED: 'false',
    MEMINDEX_DEDUP_COSINE_THRESHOLD: '0.80',
    MEMINDEX_DEDUP_IDF_VETO_DF: '10',
    MEMINDEX_DEDUP_MIN_SHARED_TOKENS: '2',
    MEMINDEX_DEDUP_MIN_PROJECT_DOCS: '10',
    MEMINDEX_DEDUP_MAX_SCAN: '2000',
    MEMINDEX_DEDUP_MAX_BACKFILL_ROWS: '50000',
    MEMINDEX_TOOL_USES_RETENTION_DAYS: '0',
    MEMINDEX_WORKER_AUTOSTART: 'true',
    MEMINDEX_PROJECT_NAME_SOURCE: 'path',
  };

  static getAllDefaults(): SettingsDefaults {
    return { ...this.DEFAULTS };
  }

  static get(key: keyof SettingsDefaults): string {
    const value = process.env[key] ?? this.DEFAULTS[key];
    if (key === 'MEMINDEX_WORKER_HOST') {
      return this.normalizeWorkerHost(value);
    }
    return value;
  }

  private static normalizeWorkerHost(host: string): string {
    return host === 'localhost' ? '127.0.0.1' : host;
  }

  private static finalizeSettings(settings: SettingsDefaults, applyEnvOverrides: boolean): SettingsDefaults {
    const result = applyEnvOverrides ? this.applyEnvOverrides(settings) : settings;
    result.MEMINDEX_WORKER_HOST = this.normalizeWorkerHost(result.MEMINDEX_WORKER_HOST);
    return result;
  }

  static getInt(key: keyof SettingsDefaults): number {
    const value = this.get(key);
    return parseInt(value, 10);
  }

  private static applyEnvOverrides(settings: SettingsDefaults): SettingsDefaults {
    const result = { ...settings };
    for (const key of Object.keys(this.DEFAULTS) as Array<keyof SettingsDefaults>) {
      if (process.env[key] !== undefined) {
        result[key] = process.env[key]!;
      }
    }
    return result;
  }

  static loadFromFile(
    settingsPath: string,
    applyEnvOverrides = true,
    options: { readOnly?: boolean } = {},
  ): SettingsDefaults {
    try {
      if (!existsSync(settingsPath)) {
        const defaults = this.getAllDefaults();
        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(settingsPath, defaults, { mode: 0o600 });
            for (const raised of RAISED_DEADLINE_DEFAULTS) markRaisedDefaultDone(settingsPath, raised);
            console.warn('[SETTINGS] Created settings file with defaults:', settingsPath);
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to create settings file, using in-memory defaults:', settingsPath, error instanceof Error ? error.message : String(error));
          }
        }
        return this.finalizeSettings(defaults, applyEnvOverrides);
      }

      const settingsData = readFileSync(settingsPath, 'utf-8');
      const settings = parseJsonWithBom<Record<string, any>>(settingsData);

      const settingsRoot: Record<string, any> = settingsTarget(settings);
      const hasNestedEnv = settingsRoot !== settings;
      let flatSettings: Record<string, any> = withLegacySettingKeys(settingsRoot);
      const writableRoot = withoutStaleRootCopies(settings);
      const hasPeerRootKeys = hasNestedEnv && Object.keys(writableRoot).some((key) => key !== 'env');
      if (hasNestedEnv) {
        if (!hasPeerRootKeys && !options.readOnly) {
          try {
            writeJsonFileAtomic(settingsPath, flatSettings, { mode: 0o600 });
            console.warn('[SETTINGS] Migrated settings file from nested to flat schema:', settingsPath);
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to auto-migrate settings file:', settingsPath, error instanceof Error ? error.message : String(error));
          }
        }
      }

      if (hasRetiredOpenRouterDefault(flatSettings)) {
        const retiredModel = String(flatSettings.MEMINDEX_OPENROUTER_MODEL).trim();
        flatSettings = {
          ...flatSettings,
          MEMINDEX_OPENROUTER_MODEL: this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL,
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            console.warn(
              `[SETTINGS] Migrated OpenRouter model off the retired default ${retiredModel} to ${this.DEFAULTS.MEMINDEX_OPENROUTER_MODEL}:`,
              settingsPath,
            );
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to migrate the retired OpenRouter model:', settingsPath, error instanceof Error ? error.message : String(error));
          }
        }
      }

      for (const raised of RAISED_DEADLINE_DEFAULTS) {
        if (existsSync(raisedDefaultMarkerPath(settingsPath, raised))) continue;
        if (flatSettings[raised.key] !== raised.legacy) {
          if (!options.readOnly) markRaisedDefaultDone(settingsPath, raised);
          continue;
        }
        flatSettings = {
          ...flatSettings,
          [raised.key]: this.DEFAULTS[raised.key],
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            markRaisedDefaultDone(settingsPath, raised);
            console.warn(
              `[SETTINGS] Migrated ${raised.key} off the old ${raised.legacy}ms default to ${this.DEFAULTS[raised.key]}ms:`,
              settingsPath,
            );
          } catch (error: unknown) {
            const reported = `${raised.key}\0${settingsPath}`;
            if (!raisedDefaultFailuresReported.has(reported)) {
              raisedDefaultFailuresReported.add(reported);
              console.warn(
                `[SETTINGS] Failed to migrate ${raised.key}; using the new default in memory (reported once per process):`,
                settingsPath,
                error instanceof Error ? error.message : String(error),
              );
            }
          }
        }
      }

      const result: SettingsDefaults = { ...this.DEFAULTS };
      for (const key of Object.keys(this.DEFAULTS) as Array<keyof SettingsDefaults>) {
        if (flatSettings[key] !== undefined) {
          result[key] = coercePersistedSettingValue(flatSettings[key]) as string;
        }
      }

      return this.finalizeSettings(result, applyEnvOverrides);
    } catch (error: unknown) {
      console.warn('[SETTINGS] Failed to load settings, using defaults:', settingsPath, error instanceof Error ? error.message : String(error));
      const defaults = this.getAllDefaults();
      return this.finalizeSettings(defaults, applyEnvOverrides);
    }
  }
}
