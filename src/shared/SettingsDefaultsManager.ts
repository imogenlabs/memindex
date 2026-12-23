import { parseEnv } from 'util';

import { readFileSync, existsSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { homedir, hostname } from 'os';
import { HOOK_TIMEOUTS, defaultSessionInitRequestTimeoutMs, getTimeout } from './hook-constants.js';
import { parseJsonWithBom, stripUtf8Bom, writeJsonFileAtomic } from './atomic-json.js';
import { isOpenRouterApiUrl } from './openrouter-base-url.js';
import { withLegacySettingKeys } from './env-compat.js';
import { expandHome } from './expand-home.js';
import { settingsTarget, withoutStaleRootCopies } from './settings-document.js';
import { ISOLATED_IDLE_EXIT_SEC, defaultWorkerPort, isIsolatedHome, userServerPort, usualWindowsWorkerPort } from './worker-isolation.js';

const RETIRED_OPENROUTER_DEFAULT_MODELS: ReadonlySet<string> = new Set([
  'xiaomi/mimo-v2-flash:free',
  // OpenRouter lists no endpoint for it any more: every observer call 404s (#7179).
  'cohere/north-mini-code:free',
]);

function coercePersistedSettingValue(value: unknown): unknown {
  return typeof value === 'boolean' ? String(value) : value;
}

// Model policy: memindex never pins a dated Claude model id. Defaults use
// Claude Code's aliases (`haiku`, `sonnet`, `opus`), which resolve to the
// newest model of that tier, because each new Anthropic release is cheaper or
// better at the same price. Older installs had `claude-haiku-4-5-20251001`
// written into settings.json by the default or the installer; rewrite exactly
// those shipped ids to the alias. A gateway install is left alone, since a custom
// endpoint serves its own model names: either the saved auth method says gateway,
// or the process environment or memindex .env next to settings.json sets
// ANTHROPIC_BASE_URL (how the installer detects one; such installs often never
// save the auth method).
const PINNED_SHIPPED_HAIKU_MODELS: ReadonlySet<string> = new Set([
  'claude-haiku-4-5-20251001',
  'claude-haiku-4-5',
]);
const PINNED_SHIPPED_SONNET_MODELS: ReadonlySet<string> = new Set([
  'claude-sonnet-4-5',
  'claude-sonnet-4-6',
]);

function envFileSetsAnthropicBaseUrl(settingsPath: string): boolean {
  const envFile = process.env.MEMINDEX_ENV_FILE ?? join(dirname(settingsPath), '.env');
  try {
    if (!existsSync(envFile)) return false;
    // Parse it the way the worker does (EnvManager's parseEnvFile), so this sees
    // exactly the base URL the worker will use: BOM stripped, empty means unset.
    const parsed = parseEnv(stripUtf8Bom(readFileSync(envFile, 'utf-8'))) as Record<string, string>;
    return Boolean(parsed.ANTHROPIC_BASE_URL);
  } catch {
    return true;  // unreadable: assume a gateway and leave the model alone
  }
}

/** The alias a shipped pinned Claude model moves to, or null to leave the model alone. */
function aliasForPinnedShippedModel(flatSettings: Record<string, any>, settingsPath: string): 'haiku' | 'sonnet' | null {
  const model = flatSettings.MEMINDEX_MODEL;
  if (typeof model !== 'string') return null;
  const trimmed = model.trim();
  const alias = PINNED_SHIPPED_HAIKU_MODELS.has(trimmed) ? 'haiku'
    : PINNED_SHIPPED_SONNET_MODELS.has(trimmed) ? 'sonnet'
    : null;
  if (alias === null) return null;
  const authMethod = typeof flatSettings.MEMINDEX_CLAUDE_AUTH_METHOD === 'string'
    ? flatSettings.MEMINDEX_CLAUDE_AUTH_METHOD.trim()
    : '';
  return authMethod !== 'gateway'
    && !process.env.ANTHROPIC_BASE_URL
    && !envFileSetsAnthropicBaseUrl(settingsPath) ? alias : null;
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

interface RaisedDefault {
  key: 'MEMINDEX_LLM_TIMEOUT_MS' | 'MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS' | 'MEMINDEX_REDACT_ENABLED' | 'MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS';
  legacy: string;
  markerTag: string;
}

const RAISED_DEFAULTS: readonly RaisedDefault[] = [
  { key: 'MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS', legacy: '400000', markerTag: 'observer-conversation-budget-migrated-v1' },
  { key: 'MEMINDEX_REDACT_ENABLED', legacy: 'false', markerTag: 'redaction-default-migrated-v1' },
  { key: 'MEMINDEX_LLM_TIMEOUT_MS', legacy: '30000', markerTag: 'llm-timeout-migrated-v1' },
  { key: 'MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS', legacy: '30000', markerTag: 'field-optimize-timeout-migrated-v1' },
];

function raisedDefaultMarkerPath(settingsPath: string, raised: RaisedDefault): string {
  return join(dirname(settingsPath), `.${basename(settingsPath)}.${raised.markerTag}`);
}

function markRaisedDefaultDone(settingsPath: string, raised: RaisedDefault): void {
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
  MEMINDEX_CONTEXT_PROJECTS: string;
  MEMINDEX_WORKER_PORT: string;
  MEMINDEX_WORKER_HOST: string;
  // Hosted server only: its note queue. The public repo dropped these with the server.
  MEMINDEX_QUEUE_ENGINE: string;
  MEMINDEX_REDIS_URL: string;
  MEMINDEX_REDIS_HOST: string;
  MEMINDEX_REDIS_PORT: string;
  MEMINDEX_REDIS_MODE: string;
  MEMINDEX_QUEUE_REDIS_PREFIX: string;
  MEMINDEX_WORKER_HEARTBEAT_STALE_MS: string;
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
  MEMINDEX_PROVIDER_BY_SOURCE: string;
  MEMINDEX_OBSERVER_ENABLED: string;
  MEMINDEX_DISABLE_SUMMARY: string;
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
  MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE: string;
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
  MEMINDEX_LOG_RETENTION_DAYS: string;
  MEMINDEX_PYTHON_VERSION: string;
  CLAUDE_CODE_PATH: string;
  MEMINDEX_CLAUDE_CONFIG_DIR: string;
  MEMINDEX_OBSERVER_CLAUDE_CONFIG_DIR: string;
  MEMINDEX_MODE: string;
  MEMINDEX_SKILLS_DISABLED: string;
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
  MEMINDEX_BRANCH_MEMORY_ENABLED: string;
  MEMINDEX_BRANCH_ACTIVE_DAYS: string;
  MEMINDEX_SEND_BRANCH_TO_HOSTING: string;
  MEMINDEX_REINFORCE_ALPHA: string;
  MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: string;
  MEMINDEX_WELCOME_HINT_ENABLED: string;
  MEMINDEX_WORK_STATE_ENABLED: string;
  MEMINDEX_FILE_READ_GATE_ENABLED: string;
  MEMINDEX_ENDLESS_MODE_ENABLED: string;
  MEMINDEX_PI_TOOL_HINT_ENABLED: string;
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
  MEMINDEX_CHROMA_SEARCH_BUDGET_MS: string;
  MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS: string;
  MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS: string;
  MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO: string;
  MEMINDEX_CHROMA_PROCESS_NICE: string;
  MEMINDEX_CHROMA_EXCLUDE_NEWER: string;
  MEMINDEX_CHROMA_MEMORY_LIMIT_MB: string;
  MEMINDEX_CHROMA_EMBEDDING_FUNCTION: string;
  MEMINDEX_CHROMA_FACT_MODE: string;
  MEMINDEX_CHROMA_UVX_PATH: string;
  MEMINDEX_SEARCH_RECENCY_DAYS: string;
  MEMINDEX_HOSTING_OFFER: string;
  MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED: string;
  MEMINDEX_CLOUD_SYNC_TOKEN: string;
  MEMINDEX_CLOUD_SYNC_USER_ID: string;
  MEMINDEX_CLOUD_SYNC_HUB_URL: string;
  MEMINDEX_CLOUD_SYNC_DEVICE_ID: string;
  MEMINDEX_CLOUD_SYNC_DEVICE_NAME: string;
  MEMINDEX_CLOUD_SYNC_WS: string;    // live updates via Supabase Realtime — 'false' disables live updates (HTTP polling only)
  // Content flush knobs. 200-op pages + 30s timeout hit hub projection_busy
  // (#3618). Defaults: 40 ops / 90s (hub projection lease).
  MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE: string;
  MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS: string;
  MEMINDEX_LLM_TIMEOUT_MS: string;
  MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS: string;
  MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: string;
  MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS: string;
  MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS: string;
  MEMINDEX_TV_TOKEN: string;
  MEMINDEX_AUTH_MODE: string;
  MEMINDEX_RUNTIME: string;
  MEMINDEX_SERVER_URL: string;
  MEMINDEX_SERVER_API_KEY: string;
  MEMINDEX_SERVER_PROJECT_ID: string;
  MEMINDEX_SERVER_BETA_URL: string;
  MEMINDEX_SERVER_BETA_API_KEY: string;
  MEMINDEX_SERVER_BETA_PROJECT_ID: string;
  MEMINDEX_JIRA_BASE_URL: string;
  MEMINDEX_JIRA_EMAIL: string;
  MEMINDEX_JIRA_API_TOKEN: string;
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
    MEMINDEX_MODEL: 'haiku',
    MEMINDEX_CONTEXT_OBSERVATIONS: '50',
    MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: 'false',
    MEMINDEX_CONTEXT_PROJECTS: 'current',
    MEMINDEX_WORKER_PORT: String(defaultWorkerPort()),
    MEMINDEX_WORKER_HOST: '127.0.0.1',
    MEMINDEX_QUEUE_ENGINE: 'sqlite',
    MEMINDEX_REDIS_URL: '',
    MEMINDEX_REDIS_HOST: '127.0.0.1',
    MEMINDEX_REDIS_PORT: '6379',
    MEMINDEX_REDIS_MODE: 'external',
    MEMINDEX_QUEUE_REDIS_PREFIX: `memindex_${process.env.MEMINDEX_WORKER_PORT ?? (process.platform === 'win32' && !isIsolatedHome()
      ? usualWindowsWorkerPort() : 38700 + ((process.getuid?.() ?? 77) % 100))}`,
    MEMINDEX_WORKER_HEARTBEAT_STALE_MS: '120000',
    MEMINDEX_ALLOWED_ORIGINS: '',
    MEMINDEX_PUBLIC_URL: '',
    MEMINDEX_API_TIMEOUT_MS: String(getTimeout(HOOK_TIMEOUTS.API_REQUEST)),
    MEMINDEX_SESSION_INIT_TIMEOUT_MS: String(defaultSessionInitRequestTimeoutMs()),
    MEMINDEX_IDLE_EXIT_SEC: isIsolatedHome() ? ISOLATED_IDLE_EXIT_SEC : '0',
    MEMINDEX_SKIP_TOOLS: 'ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion',
    MEMINDEX_SKIP_BASH_PATTERNS: '',
    MEMINDEX_SKIP_SUBAGENT_OBSERVATIONS: 'false',
    MEMINDEX_SKIP_AGENT_TYPES: '',
    MEMINDEX_CAPTURE_ADVISOR_CALLS: 'false',
    MEMINDEX_PROVIDER: 'claude',
    MEMINDEX_PROVIDER_BY_SOURCE: '',
    MEMINDEX_OBSERVER_ENABLED: 'true',
    MEMINDEX_DISABLE_SUMMARY: 'false',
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
    MEMINDEX_OPENROUTER_MODEL: 'meta/muse-ember-1.1:free',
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
    // claude (requires a Claude login or key), codex (ChatGPT login), gemini, openrouter, openai-compatible, or off. Empty means claude.
    MEMINDEX_QUOTA_FALLBACK_PROVIDER: 'claude',
    MEMINDEX_QUOTA_FALLBACK_MODEL: '',
    MEMINDEX_QUOTA_ALLOW_EXTRA_USAGE: 'false',
    MEMINDEX_QUOTA_THRESHOLD_FIVE_HOUR: '0.95',
    MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY: '0.93',
    MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_OPUS: '0.93',
    MEMINDEX_QUOTA_THRESHOLD_SEVEN_DAY_SONNET: '0.92',
    MEMINDEX_QUOTA_THRESHOLD_OVERAGE: '0.95',
    MEMINDEX_DATA_DIR: join(homedir(), '.memindex'),
    MEMINDEX_SNAPSHOT_ENABLED: 'true',
    MEMINDEX_SNAPSHOT_INTERVAL_HOURS: '24',
    MEMINDEX_SNAPSHOT_KEEP: '3',
    MEMINDEX_LOG_LEVEL: 'INFO',
    MEMINDEX_LOG_RETENTION_DAYS: '30',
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
    MEMINDEX_BRANCH_MEMORY_ENABLED: 'true',
    MEMINDEX_BRANCH_ACTIVE_DAYS: '14',
    MEMINDEX_SEND_BRANCH_TO_HOSTING: 'true',
    MEMINDEX_REINFORCE_ALPHA: '0',
    MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'true',
    MEMINDEX_WELCOME_HINT_ENABLED: 'true',
    MEMINDEX_WORK_STATE_ENABLED: 'true',
    MEMINDEX_FILE_READ_GATE_ENABLED: 'true',
    MEMINDEX_ENDLESS_MODE_ENABLED: 'true',
    MEMINDEX_PI_TOOL_HINT_ENABLED: 'false',
    MEMINDEX_FOLDER_CLAUDEMD_ENABLED: 'false',
    MEMINDEX_FOLDER_USE_LOCAL_MD: 'false',
    MEMINDEX_TRANSCRIPTS_ENABLED: 'true',
    MEMINDEX_TRANSCRIPTS_CONFIG_PATH: join(homedir(), '.memindex', 'transcript-watch.json'),
    MEMINDEX_CODEX_TRANSCRIPT_INGESTION: 'false',
    MEMINDEX_CODEX_SUBAGENT_INGESTION: 'false',
    MEMINDEX_MAX_CONCURRENT_AGENTS: '2',
    MEMINDEX_SKILLS_DISABLED: '',
    MEMINDEX_OBSERVER_MAX_CONVERSATION_CHARS: '100000',
    MEMINDEX_OBSERVER_CONTEXT_WINDOW: '',
    MEMINDEX_OBSERVER_MAX_OUTPUT_TOKENS: '4096',
    MEMINDEX_OBSERVE_BARE_PROMPTS: 'false',
    MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD: '3',
    MEMINDEX_REDACT_ENABLED: 'true',
    MEMINDEX_REDACT_DISABLED_BUILTINS: '',
    MEMINDEX_REDACT_CUSTOM_PATTERNS: '[]',
    MEMINDEX_REDACT_LOG_MATCHES: 'false',
    MEMINDEX_EXCLUDED_PROJECTS: '',
    MEMINDEX_PROJECT_ENVIRONMENTS: '[]',
    MEMINDEX_FOLDER_MD_EXCLUDE: '[]',
    MEMINDEX_FOLDER_MD_SKELETON_DENYLIST: '[]',
    MEMINDEX_SEMANTIC_INJECT: 'auto',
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
    MEMINDEX_CHROMA_SEARCH_BUDGET_MS: '20000',
    MEMINDEX_CHROMA_MUTATION_TIMEOUT_MS: '600000',
    MEMINDEX_CHROMA_MAX_PENDING_MUTATIONS: '5000',
    MEMINDEX_CHROMA_BACKFILL_PAUSE_RATIO: '1',
    MEMINDEX_CHROMA_PROCESS_NICE: '10',
    MEMINDEX_CHROMA_EXCLUDE_NEWER: 'default',
    MEMINDEX_CHROMA_MEMORY_LIMIT_MB: '2048',
    MEMINDEX_CHROMA_EMBEDDING_FUNCTION: 'default',
    // How observation facts enter the vector index. 'separate' keeps the
    // historical one-document-per-fact shape; 'joined' embeds one document for
    // all of a row's facts; 'off' leaves them out and indexes the narrative and
    // other fields. Changing it rebuilds the collection from SQLite once, at
    // the next worker start, so the old documents go away.
    MEMINDEX_CHROMA_FACT_MODE: 'separate',
    MEMINDEX_CHROMA_UVX_PATH: '',
    MEMINDEX_SEARCH_RECENCY_DAYS: '90',
    MEMINDEX_HOSTING_OFFER: 'true',
    MEMINDEX_CLAUDE_AUTO_MEMORY_DISABLED: '', // 'true' when install wrote CLAUDE_CODE_DISABLE_AUTO_MEMORY itself; uninstall removes only then
    MEMINDEX_CLOUD_SYNC_TOKEN: '',
    MEMINDEX_CLOUD_SYNC_USER_ID: '',
    MEMINDEX_CLOUD_SYNC_HUB_URL: '',
    MEMINDEX_CLOUD_SYNC_DEVICE_ID: '',
    MEMINDEX_CLOUD_SYNC_DEVICE_NAME: hostname(),
    MEMINDEX_CLOUD_SYNC_WS: 'true',
    MEMINDEX_CLOUD_SYNC_CONTENT_BATCH_SIZE: '40',
    MEMINDEX_CLOUD_SYNC_REQUEST_TIMEOUT_MS: '90000',
    MEMINDEX_LLM_TIMEOUT_MS: String(DEFAULT_LLM_TIMEOUT_MS),
    MEMINDEX_LLM_STREAM_IDLE_TIMEOUT_MS: '90000',
    MEMINDEX_FIELD_OPTIMIZE_TIMEOUT_MS: String(DEFAULT_LLM_TIMEOUT_MS),
    MEMINDEX_FIELD_CONDENSE_MAX_THINKING_TOKENS: '',
    MEMINDEX_FIELD_CONDENSE_MAX_REPLY_CHARS: '',
    MEMINDEX_TV_TOKEN: '',
    MEMINDEX_AUTH_MODE: 'api-key',
    MEMINDEX_RUNTIME: 'worker',
    MEMINDEX_SERVER_URL: `http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT ?? String(userServerPort())}`,
    MEMINDEX_SERVER_API_KEY: '',
    MEMINDEX_SERVER_PROJECT_ID: '',
    MEMINDEX_SERVER_BETA_URL: `http://127.0.0.1:${process.env.MEMINDEX_SERVER_PORT ?? String(userServerPort())}`,
    MEMINDEX_SERVER_BETA_API_KEY: '',
    MEMINDEX_SERVER_BETA_PROJECT_ID: '',
    MEMINDEX_JIRA_BASE_URL: '',
    MEMINDEX_JIRA_EMAIL: '',
    MEMINDEX_JIRA_API_TOKEN: '',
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
    if (process.platform !== 'win32' || isIsolatedHome()) return { ...this.DEFAULTS };
    const port = String(defaultWorkerPort());
    return {
      ...this.DEFAULTS,
      MEMINDEX_WORKER_PORT: port,
    };
  }

  static get(key: keyof SettingsDefaults): string {
    const dynamicPortDefault = process.platform === 'win32' && key === 'MEMINDEX_WORKER_PORT';
    const value = process.env[key] ?? (dynamicPortDefault ? this.getAllDefaults()[key] : this.DEFAULTS[key]);
    if (key === 'MEMINDEX_WORKER_HOST') {
      return this.normalizeWorkerHost(value);
    }
    // Callers join the data dir into file paths, and fs reads a leading `~` as
    // a directory name, so expand it the way paths.ts resolves the data dir
    // (#3350). Otherwise an env value like `~/.memindex-work` sends the worker
    // settings to `<cwd>/~/.memindex-work/settings.json`.
    if (key === 'MEMINDEX_DATA_DIR') {
      return expandHome(value);
    }
    return value;
  }

  private static normalizeWorkerHost(host: string): string {
    return host === 'localhost' ? '127.0.0.1' : host;
  }

  private static finalizeSettings(settings: SettingsDefaults, applyEnvOverrides: boolean): SettingsDefaults {
    const result = applyEnvOverrides ? this.applyEnvOverrides(settings) : settings;
    result.MEMINDEX_WORKER_HOST = this.normalizeWorkerHost(result.MEMINDEX_WORKER_HOST);
    // The default points at <home>/.memindex, and fresh settings files persist
    // it, so a custom MEMINDEX_DATA_DIR would still share the home install's
    // transcript watches. Only an explicitly configured path is kept as is.
    // The data dir is home-expanded the same way paths.ts resolves it, so every
    // reader of this setting gets one absolute path.
    const dataDir = result.MEMINDEX_DATA_DIR?.trim();
    if (dataDir && result.MEMINDEX_TRANSCRIPTS_CONFIG_PATH === this.DEFAULTS.MEMINDEX_TRANSCRIPTS_CONFIG_PATH) {
      result.MEMINDEX_TRANSCRIPTS_CONFIG_PATH = join(expandHome(dataDir), 'transcript-watch.json');
    }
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
        const isLauncherInjectedPort = process.env.MEMINDEX_WORKER_PORT_FROM_LAUNCHER === '1';
        const rawWorkerPort = isLauncherInjectedPort ? undefined : process.env.MEMINDEX_WORKER_PORT?.trim();
        const parsedWorkerPort = rawWorkerPort && /^\d+$/.test(rawWorkerPort) ? Number(rawWorkerPort) : NaN;
        const explicitWorkerPort = parsedWorkerPort >= 1 && parsedWorkerPort <= 65535 ? String(parsedWorkerPort) : null;
        if (explicitWorkerPort) {
          defaults.MEMINDEX_WORKER_PORT = explicitWorkerPort;
          defaults.MEMINDEX_QUEUE_REDIS_PREFIX = `memindex_${explicitWorkerPort}`;
        }
        if (!options.readOnly) {
          try {
            const persisted: Partial<SettingsDefaults> = { ...defaults };
            if (!explicitWorkerPort && process.platform === 'win32' && !isIsolatedHome()) {
              delete persisted.MEMINDEX_WORKER_PORT;
              delete persisted.MEMINDEX_QUEUE_REDIS_PREFIX;
            }
            writeJsonFileAtomic(settingsPath, persisted, { mode: 0o600 });
            for (const raised of RAISED_DEFAULTS) markRaisedDefaultDone(settingsPath, raised);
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

      const pinnedModelAlias = aliasForPinnedShippedModel(flatSettings, settingsPath);
      if (pinnedModelAlias !== null) {
        const pinnedModel = String(flatSettings.MEMINDEX_MODEL).trim();
        flatSettings = {
          ...flatSettings,
          MEMINDEX_MODEL: pinnedModelAlias,
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            // stderr, never stdout — same JSON-on-stdout contract as above.
            console.warn(
              `[SETTINGS] Migrated Claude model off the pinned ${pinnedModel} to ${pinnedModelAlias}:`,
              settingsPath,
            );
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to migrate the pinned Claude model:', settingsPath, error instanceof Error ? error.message : String(error));
            // Continue with the in-memory migration even if the write fails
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

      for (const raised of RAISED_DEFAULTS) {
        if (existsSync(raisedDefaultMarkerPath(settingsPath, raised))) continue;
        if (coercePersistedSettingValue(flatSettings[raised.key]) !== raised.legacy) {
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
            const unit = raised.key.endsWith('_MS') ? 'ms' : '';
            console.warn(
              `[SETTINGS] Migrated ${raised.key} off the old ${raised.legacy}${unit} default to ${this.DEFAULTS[raised.key]}${unit}:`,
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

      const result: SettingsDefaults = this.getAllDefaults();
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
