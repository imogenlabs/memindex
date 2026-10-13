
import { readFileSync, existsSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { homedir, hostname } from 'os';
import { HOOK_TIMEOUTS, defaultSessionInitRequestTimeoutMs, getTimeout } from './hook-constants.js';
import { parseJsonWithBom, writeJsonFileAtomic } from './atomic-json.js';
import { isOpenRouterApiUrl } from './openrouter-base-url.js';
import { withLegacySettingKeys } from './env-compat.js';
import { settingsTarget, withoutStaleRootCopies } from './settings-document.js';

// A fresh settings.json is seeded with EVERY default (see loadFromFile), and
// persisted values then win over DEFAULTS. So any install created after the
// Telegram notifier shipped (#2084) has that era's trigger list frozen on
// disk, and adding a type to the default list can never reach it — the new
// type would silently never notify. Rewrite the one exact legacy value to the
// current default; any other list is user-customized and is left untouched.
//
// This cannot distinguish a user who deliberately set exactly 'security_alert'
// from the seeded default — they read identically. Such a user is migrated and
// starts receiving `sensitive` notifications, which is the recoverable side of
// the trade: it is opt-out via this same key, whereas the alternative leaves
// the feature dead on arrival for every pre-existing install.
const LEGACY_TELEGRAM_TRIGGER_TYPES = 'security_alert';

/** Pinned workers.dev hub from the Cloudflare SyncHub era. */
const LEGACY_CLOUD_SYNC_HUB_HOST = 'sync-hub.black-pond-afbb.workers.dev';
/**
 * Production cmem-sync Supabase function, which Connect handed out for a few
 * hours after the Supabase cutover. Supabase's Cloudflare WAF blocks plain
 * memory pushes there; the sync.cmem.ai proxy gzips them through.
 */
const DIRECT_SUPABASE_CLOUD_SYNC_HUB_HOST = 'ziczmqtpmaxbornfghye.supabase.co';
/** Canonical Pro hub after the Fly cutover. */
const CANONICAL_CLOUD_SYNC_HUB_URL = 'https://sync.cmem.ai';

// OpenRouter retires `:free` model ids on its own schedule, and the same seeding
// (every default written on first load, persisted values winning over
// DEFAULTS) freezes the shipped OpenRouter default on disk. When that id is
// retired, every observer call 404s and nothing is remembered — the
// xiaomi/mimo-v2-flash:free outage (#3659). Rewrite a retired shipped default
// to the current one, but only for a tuple that talks to openrouter.ai (blank
// or openrouter.ai base URL): a custom OpenAI-compatible endpoint or the cmem
// gateway serves its own model ids, and any other value is a deliberate
// choice. Add the next retired shipped default here.
const RETIRED_OPENROUTER_DEFAULT_MODELS: ReadonlySet<string> = new Set([
  'xiaomi/mimo-v2-flash:free',
]);

/**
 * Every SettingsDefaults key is declared `string`, because that is how every
 * writer seeds it and how every gate reads it: the Chroma gates test
 * `AGENT_MEM_CHROMA_ENABLED !== 'false'`, not `!== false`. settings.json is
 * hand-editable JSON, though, so a user who writes `"AGENT_MEM_CHROMA_ENABLED":
 * false` (unquoted) puts the JSON boolean there, which is `!== 'false'` and
 * leaves chroma running with nothing reporting that the setting was ignored
 * (#4630).
 *
 * Render a JSON boolean as the string the key declares so both spellings mean
 * the same thing to every consumer. Numbers are deliberately left alone: the
 * deadline migrations treat a hand-written number as the user choosing it, and
 * anything else is passed through untouched so this never rewrites a value it
 * does not understand.
 */
function coercePersistedSettingValue(value: unknown): unknown {
  return typeof value === 'boolean' ? String(value) : value;
}

function hasRetiredOpenRouterDefault(flatSettings: Record<string, any>): boolean {
  const model = flatSettings.AGENT_MEM_OPENROUTER_MODEL;
  if (typeof model !== 'string' || !RETIRED_OPENROUTER_DEFAULT_MODELS.has(model.trim())) {
    return false;
  }
  const baseUrl = typeof flatSettings.AGENT_MEM_OPENROUTER_BASE_URL === 'string'
    ? flatSettings.AGENT_MEM_OPENROUTER_BASE_URL.trim()
    : '';
  return baseUrl === '' || isOpenRouterApiUrl(baseUrl);
}

/**
 * Per-attempt deadline for one observer LLM request, in ms (retry.ts), shared
 * by every non-streamed request (Gemini, Codex, the cmem.ai gateway, and an
 * OpenAI-compatible endpoint that refuses streaming). Streamed OpenRouter and
 * OpenAI-compatible requests are bounded by liveness instead: a 90s idle
 * timeout and a 300s cap (streamed-chat-completion.ts).
 *
 * A deadline exists to catch a hung request, not to cut off a slow one. The
 * gateway's normal latency runs p90 40–72s and p99 ~100–140s by day, so the old
 * 30s abandoned ~20% of served requests — output discarded while the gateway,
 * which does not stop upstream work when a client disconnects, can still
 * complete and bill it. 180s clears the worst observed daily p99 with margin,
 * stays below the gateway's own 240s request timeout, and matches the 3 minutes
 * the Claude provider already waits before calling an observer response stalled.
 */
export const DEFAULT_LLM_TIMEOUT_MS = 180_000;

/**
 * A per-request deadline whose shipped default was raised after installs had
 * seeded the old one. Every settings.json seeded while 30000 was the default
 * holds it on disk, and persisted values win over DEFAULTS, so a raise could
 * never reach those installs. The move rewrites the exact string the seeders
 * wrote; any other value, including a hand-written number, is a deliberate
 * choice and is left untouched.
 *
 * It runs once per settings file and key (see the marker below), so a "30000"
 * the user sets afterwards is kept. The first run, like the Telegram migration,
 * cannot tell a deliberately kept "30000" from the seeded one. The trade favors
 * the recoverable side: a deadline that is too long only delays noticing a hung
 * request, one that is too short discards work that may be paid for, and any
 * other value (or the env var) keeps a short one.
 */
interface RaisedDeadlineDefault {
  key: 'AGENT_MEM_LLM_TIMEOUT_MS' | 'AGENT_MEM_FIELD_OPTIMIZE_TIMEOUT_MS';
  /** The exact string the seeders wrote while it was the default. */
  legacy: string;
  /** Names this key's marker, so each move gets its own one chance. */
  markerTag: string;
}

const RAISED_DEADLINE_DEFAULTS: readonly RaisedDeadlineDefault[] = [
  // Seeded from #4125 (13.25.2) until #4278.
  { key: 'AGENT_MEM_LLM_TIMEOUT_MS', legacy: '30000', markerTag: 'llm-timeout-migrated-v1' },
  // Seeded from #4136 until the field pass got the same deadline.
  { key: 'AGENT_MEM_FIELD_OPTIMIZE_TIMEOUT_MS', legacy: '30000', markerTag: 'field-optimize-timeout-migrated-v1' },
];

// Present ⇔ this settings file has had its one chance at the move for that key.
// It is the marker-file shape of ProcessManager's `.cwd-remap-applied-v1`, kept
// next to the settings file and named after it. It is written once the file
// holds a value the move leaves alone: after a saved rewrite, or when there was
// nothing to move. It is never written after a failed rewrite, so a read-only
// settings.json keeps getting the new default in memory.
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
    // Nothing is lost: without the marker the next load checks again, and a
    // file that no longer holds "30000" is left alone either way.
  }
}

// Moves whose rewrite already failed in this process, per key and settings
// file. A read-only settings.json (a symlink into the Nix store) fails on every
// load, and every observer request loads settings (retry.ts), so the failure is
// said once.
const raisedDefaultFailuresReported = new Set<string>();

function migratedCloudSyncHubUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const hostname = new URL(trimmed).hostname;
    if (hostname === LEGACY_CLOUD_SYNC_HUB_HOST || hostname === DIRECT_SUPABASE_CLOUD_SYNC_HUB_HOST) {
      return CANONICAL_CLOUD_SYNC_HUB_URL;
    }
  } catch {
    return null;
  }
  return null;
}

export interface SettingsDefaults {
  AGENT_MEM_MEMORY_SEARCH_HOOK_ENABLED: string;
  AGENT_MEM_MEMORY_INSTRUCTIONS_ENABLED: string;
  AGENT_MEM_MEMORY_WATCH_ROOTS: string;
  AGENT_MEM_MODEL: string;
  AGENT_MEM_CONTEXT_OBSERVATIONS: string;
  AGENT_MEM_SESSION_START_INCLUDE_ALL_SOURCES: string;
  AGENT_MEM_WORKER_PORT: string;
  AGENT_MEM_WORKER_HOST: string;
  AGENT_MEM_ALLOWED_ORIGINS: string;
  AGENT_MEM_PUBLIC_URL: string;
  AGENT_MEM_API_TIMEOUT_MS: string;
  AGENT_MEM_SESSION_INIT_TIMEOUT_MS: string;
  AGENT_MEM_IDLE_EXIT_SEC: string;  // Worker idle-exit window in seconds; '0' (default) = never idle-exit.
  AGENT_MEM_SKIP_TOOLS: string;
  AGENT_MEM_SKIP_BASH_PATTERNS: string;
  AGENT_MEM_SKIP_SUBAGENT_OBSERVATIONS: string;  // #2736 — skip ALL subagent observations (agent id AND agent type present)
  AGENT_MEM_SKIP_AGENT_TYPES: string;            // #2736 — comma-separated subagent agent_type values to skip (e.g. workflow-subagent,Explore)
  AGENT_MEM_CAPTURE_ADVISOR_CALLS: string;       // #3165 — record Claude Code `advisor` tool calls (advice text) at Stop
  AGENT_MEM_PROVIDER: string;
  AGENT_MEM_CODEX_MODEL: string;
  AGENT_MEM_CODEX_PATH: string;
  AGENT_MEM_CODEX_REASONING_EFFORT: string;
  AGENT_MEM_CODEX_MAX_CONCURRENT_AGENTS: string;
  AGENT_MEM_CODEX_OBSERVATION_BATCH_SIZE: string;
  AGENT_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS: string;
  AGENT_MEM_CLAUDE_AUTH_METHOD: string;  
  AGENT_MEM_GEMINI_API_KEY: string;
  AGENT_MEM_GEMINI_API_KEYS: string;
  AGENT_MEM_GEMINI_MODEL: string;
  AGENT_MEM_GEMINI_RATE_LIMITING_ENABLED: string;
  AGENT_MEM_OPENROUTER_API_KEY: string;
  AGENT_MEM_OPENROUTER_API_KEYS: string;
  AGENT_MEM_OPENROUTER_MODEL: string;
  AGENT_MEM_OPENROUTER_BASE_URL: string;
  AGENT_MEM_OPENROUTER_TEMPERATURE: string;
  AGENT_MEM_OPENROUTER_SITE_URL: string;
  AGENT_MEM_OPENROUTER_APP_NAME: string;
  AGENT_MEM_OPENROUTER_EXTRA_BODY: string;
  AGENT_MEM_OPENROUTER_REASONING_EFFORT: string;
  AGENT_MEM_OPENAI_COMPAT_PRESET: string;
  AGENT_MEM_OPENAI_COMPAT_API_KEY: string;
  AGENT_MEM_OPENAI_COMPAT_API_KEYS: string;
  AGENT_MEM_OPENAI_COMPAT_BASE_URL: string;
  AGENT_MEM_OPENAI_COMPAT_MODEL: string;
  // Quota fallback. Both empty (the default) = off: dispatch is unchanged.
  AGENT_MEM_QUOTA_FALLBACK_PROVIDER: string;
  AGENT_MEM_QUOTA_FALLBACK_MODEL: string;
  // Quota guard: per-window utilization (0–1) at which a subscription observer stops (#4230).
  AGENT_MEM_QUOTA_THRESHOLD_FIVE_HOUR: string;
  AGENT_MEM_QUOTA_THRESHOLD_SEVEN_DAY: string;
  AGENT_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS: string;
  AGENT_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET: string;
  AGENT_MEM_QUOTA_THRESHOLD_OVERAGE: string;
  AGENT_MEM_DATA_DIR: string;
  AGENT_MEM_LOG_LEVEL: string;
  AGENT_MEM_PYTHON_VERSION: string;
  CLAUDE_CODE_PATH: string;
  /** #2753 — override the effective CLAUDE_CONFIG_DIR for the keychain lookup + SDK subprocess env only. Empty = fall through to process.env.CLAUDE_CONFIG_DIR / default. Never touches the worker's own MARKETPLACE_ROOT/paths. */
  AGENT_MEM_CLAUDE_CONFIG_DIR: string;
  /** #4689 — transcript-only CLAUDE_CONFIG_DIR for the spawned SDK subprocess (keeps internal session transcripts out of ~/.claude/projects). Credentials stay on the default profile; only honored when AGENT_MEM_CLAUDE_CONFIG_DIR is empty. Empty = transcripts follow the credential profile dir. */
  AGENT_MEM_OBSERVER_CLAUDE_CONFIG_DIR: string;
  AGENT_MEM_MODE: string;
  AGENT_MEM_CONTEXT_SHOW_READ_TOKENS: string;
  AGENT_MEM_CONTEXT_SHOW_WORK_TOKENS: string;
  AGENT_MEM_CONTEXT_SHOW_SAVINGS_AMOUNT: string;
  AGENT_MEM_CONTEXT_SHOW_SAVINGS_PERCENT: string;
  AGENT_MEM_CONTEXT_OBSERVATION_TYPES: string;
  AGENT_MEM_CONTEXT_OBSERVATION_CONCEPTS: string;
  AGENT_MEM_CONTEXT_FULL_COUNT: string;
  AGENT_MEM_CONTEXT_FULL_FIELD: string;
  AGENT_MEM_CONTEXT_SESSION_COUNT: string;
  AGENT_MEM_CONTEXT_SHOW_LAST_SUMMARY: string;
  AGENT_MEM_CONTEXT_SHOW_LAST_MESSAGE: string;
  AGENT_MEM_CONTEXT_MAIN_AGENT_ONLY: string;
  AGENT_MEM_REINFORCE_ALPHA: string;
  AGENT_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT: string;
  AGENT_MEM_WELCOME_HINT_ENABLED: string;
  AGENT_MEM_WORK_STATE_ENABLED: string;
  AGENT_MEM_FILE_READ_GATE_ENABLED: string;
  AGENT_MEM_FOLDER_CLAUDEMD_ENABLED: string;
  AGENT_MEM_FOLDER_USE_LOCAL_MD: string;  
  AGENT_MEM_TRANSCRIPTS_ENABLED: string;  
  AGENT_MEM_TRANSCRIPTS_CONFIG_PATH: string;  
  AGENT_MEM_CODEX_TRANSCRIPT_INGESTION: string;
  AGENT_MEM_CODEX_SUBAGENT_INGESTION: string;
  AGENT_MEM_MAX_CONCURRENT_AGENTS: string;  
  AGENT_MEM_OBSERVER_MAX_CONVERSATION_CHARS: string;
  AGENT_MEM_OBSERVER_CONTEXT_WINDOW: string;  // Observer model context window in tokens; '' = resolve automatically
  AGENT_MEM_OBSERVER_MAX_OUTPUT_TOKENS: string;  // Output-token cap on every HTTP observer request (OpenRouter, custom, gateway, Gemini)
  AGENT_MEM_OBSERVE_BARE_PROMPTS: string;  // 'true' sends a user prompt to the observer on its own; default 'false' carries it on the next tool event
  AGENT_MEM_HOOK_FAIL_LOUD_THRESHOLD: string;
  AGENT_MEM_REDACT_ENABLED: string;
  AGENT_MEM_REDACT_DISABLED_BUILTINS: string;
  AGENT_MEM_REDACT_CUSTOM_PATTERNS: string;
  AGENT_MEM_REDACT_LOG_MATCHES: string;
  AGENT_MEM_EXCLUDED_PROJECTS: string;
  AGENT_MEM_PROJECT_ENVIRONMENTS: string;
  AGENT_MEM_FOLDER_MD_EXCLUDE: string;
  AGENT_MEM_FOLDER_MD_SKELETON_DENYLIST: string;
  AGENT_MEM_SEMANTIC_INJECT: string;        
  AGENT_MEM_SEMANTIC_INJECT_LIMIT: string;  
  AGENT_MEM_SEMANTIC_INJECT_FORMAT: string;
  AGENT_MEM_TIER_ROUTING_ENABLED: string;
  AGENT_MEM_TIER_SIMPLE_MODEL: string;
  AGENT_MEM_TIER_SUMMARY_MODEL: string;
  AGENT_MEM_TIER_FAST_MODEL: string;        // #2289 — resolved by $TIER:fast in AGENT_MEM_MODEL
  AGENT_MEM_TIER_SMART_MODEL: string;       // #2289 — resolved by $TIER:smart in AGENT_MEM_MODEL
  AGENT_MEM_CHROMA_ENABLED: string;   
  AGENT_MEM_CHROMA_MODE: string;      
  AGENT_MEM_CHROMA_HOST: string;
  AGENT_MEM_CHROMA_PORT: string;
  AGENT_MEM_CHROMA_SSL: string;
  AGENT_MEM_CHROMA_API_KEY: string;
  AGENT_MEM_CHROMA_TENANT: string;
  AGENT_MEM_CHROMA_DATABASE: string;
  AGENT_MEM_CHROMA_PREWARM_TIMEOUT_MS: string;
  AGENT_MEM_CHROMA_MUTATION_TIMEOUT_MS: string;
  AGENT_MEM_CHROMA_MAX_PENDING_MUTATIONS: string;
  AGENT_MEM_CHROMA_EMBEDDING_FUNCTION: string;  // chroma-mcp embedding function for new collections
  AGENT_MEM_CHROMA_UVX_PATH: string;            // uvx binary (or its folder) to launch chroma-mcp with
  // Worker-native cloud sync. Active ⇔ TOKEN, USER_ID, and HUB_URL are all
  // non-empty — there is no separate enabled flag. HUB_URL points at the
  // two-lane sync hub (workers/sync-hub); while it is empty, sync is OFF
  // entirely (the old per-kind cmem.ai lane was deleted in the hub cutover).
  AGENT_MEM_CLOUD_SYNC_TOKEN: string;
  AGENT_MEM_CLOUD_SYNC_USER_ID: string;
  AGENT_MEM_CLOUD_SYNC_HUB_URL: string;
  AGENT_MEM_CLOUD_SYNC_DEVICE_ID: string;
  AGENT_MEM_CLOUD_SYNC_DEVICE_NAME: string;
  AGENT_MEM_CLOUD_SYNC_WS: string;    // live updates via Supabase Realtime — 'false' disables live updates (HTTP polling only)
  // Content flush knobs. 200-op pages + 30s timeout hit hub projection_busy
  // (#3618). Defaults: 40 ops / 90s (hub projection lease).
  AGENT_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE: string;
  AGENT_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS: string;
  AGENT_MEM_LLM_TIMEOUT_MS: string;
  AGENT_MEM_FIELD_OPTIMIZE_TIMEOUT_MS: string;
  // Observation TV remote broadcast. EMPTY = OFF: the read-only guard is not
  // mounted and the worker behaves exactly as before. Set (with a non-loopback
  // AGENT_MEM_WORKER_HOST) to expose ONLY /tv, /tv.html, /stream and
  // GET /api/observations to holders of this secret. Mint with:
  //   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  AGENT_MEM_TV_TOKEN: string;
  // agent-mem sign-in funnel state, written by the installer's browser-login
  // step (install.ts promptBrowserLogin/completeTrialPairing). Declared here so
  // loadFromFile round-trips them instead of dropping unknown keys.
  AGENT_MEM_PRO_TRIAL_EMAIL: string;
  AGENT_MEM_PRO_TRIAL_AT: string;
  AGENT_MEM_PRO_TRIAL_STATE: string;
  AGENT_MEM_PRO_TRIAL_ENDS_AT: string;
  AGENT_MEM_PRO_PLAN: string;
  AGENT_MEM_PRO_FALLBACK_AT: string;
  // The gateway's own words for the rejection that set AGENT_MEM_PRO_FALLBACK_AT,
  // written and cleared with it, so the session-start notice relays them.
  AGENT_MEM_PRO_FALLBACK_MESSAGE: string;
  AGENT_MEM_PRO_FALLBACK_ACTION: string;
  AGENT_MEM_PRO_FALLBACK_URL: string;
  // One-shot memory credentials delivered by browser pairing. These staging
  // fields keep the key recoverable until the user chooses a provider; when
  // agent-mem is selected the installer atomically moves them into the
  // generic OpenRouter fields and clears the staging copy.
  AGENT_MEM_PRO_MEMORY_KEY: string;
  AGENT_MEM_PRO_MEMORY_BASE_URL: string;
  AGENT_MEM_PRO_MEMORY_MODEL: string;
  AGENT_MEM_TELEGRAM_ENABLED: string;
  AGENT_MEM_TELEGRAM_BOT_TOKEN: string;
  AGENT_MEM_TELEGRAM_CHAT_ID: string;
  AGENT_MEM_TELEGRAM_WRAPUPS_ENABLED: string;
  AGENT_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED: string;
  AGENT_MEM_TELEGRAM_WRAPUP_ROUTES: string;
  AGENT_MEM_TELEGRAM_TRIGGER_TYPES: string;
  AGENT_MEM_TELEGRAM_TRIGGER_CONCEPTS: string;
  AGENT_MEM_GROK_BOT_AWARENESS_ENABLED: string;
  AGENT_MEM_GROK_BOT_AWARENESS_AGENT_IDS: string;
  AGENT_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES: string;
  AGENT_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS: string;
  AGENT_MEM_GROK_BOT_WEBHOOK_URL: string;
  AGENT_MEM_GROK_BOT_WEBHOOK_SECRET: string;
  AGENT_MEM_GROK_BOT_INJECT_ENABLED: string;
  AGENT_MEM_GROK_BOT_INJECT_AGENT_IDS: string;
  AGENT_MEM_GROK_BOT_INJECT_TIER: string;
  AGENT_MEM_GROK_BOT_INJECT_WINDOW: string;
  AGENT_MEM_GROK_BOT_INJECT_FALLBACK: string;
  AGENT_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE: string;
  AGENT_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT: string;
  AGENT_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS: string;
  AGENT_MEM_GROK_BOT_INJECT_DEBOUNCE_MS: string;
  AGENT_MEM_GROK_BOT_INJECT_STANDING_LINE: string;
  // CCS Align (Worker Watch seat, Phase 0 breathing slice). Seat-owned middle
  // cache under ~/.agent-mem/ccs-align/<viewerId>/; pull-only, never a second
  // writer on LFG/Orifice logs. See plans/2026-09-09-ccs-align.md.
  AGENT_MEM_CCS_ALIGN_ENABLED: string;
  AGENT_MEM_CCS_ALIGN_VIEWER_IDS: string;
  AGENT_MEM_CCS_ALIGN_TRIGGER_TYPES: string;
  AGENT_MEM_CCS_ALIGN_PATCH_SHADOWS: string;
  AGENT_MEM_QUEUE_ENGINE: string;
  AGENT_MEM_REDIS_URL: string;
  AGENT_MEM_REDIS_HOST: string;
  AGENT_MEM_REDIS_PORT: string;
  AGENT_MEM_REDIS_MODE: string;
  AGENT_MEM_QUEUE_REDIS_PREFIX: string;
  AGENT_MEM_AUTH_MODE: string;
  AGENT_MEM_RUNTIME: string;
  // Phase 1a (cmem-sdk rename): canonical server settings keys. Hooks read
  // these first and fall back to the legacy `*_BETA_*` keys below.
  AGENT_MEM_SERVER_URL: string;
  AGENT_MEM_SERVER_API_KEY: string;
  AGENT_MEM_SERVER_PROJECT_ID: string;
  // Legacy keys retained for back-compat with existing settings.json files.
  AGENT_MEM_SERVER_BETA_URL: string;
  AGENT_MEM_SERVER_BETA_API_KEY: string;
  AGENT_MEM_SERVER_BETA_PROJECT_ID: string;
  AGENT_MEM_DEDUP_ENABLED: string;                // #3038 — near-duplicate dedup (off by default; probabilistic)
  AGENT_MEM_DEDUP_COSINE_THRESHOLD: string;       // Tier-1 IDF-cosine threshold (0.80 = empirical short-title sweet spot)
  AGENT_MEM_DEDUP_IDF_VETO_DF: string;            // token in <= N project records is "discriminating" (vetoes a merge)
  AGENT_MEM_DEDUP_MIN_SHARED_TOKENS: string;      // require >= N shared tokens before computing cosine (sparse-vector guard)
  AGENT_MEM_DEDUP_MIN_PROJECT_DOCS: string;       // cold-start: skip fuzzy Tier-1 below N docs/project (IDF unreliable)
  AGENT_MEM_DEDUP_MAX_SCAN: string;               // cap Tier-1 candidate scan per insert (logged when hit)
  AGENT_MEM_DEDUP_MAX_BACKFILL_ROWS: string;      // dedup-scan safety valve: skip a project larger than this (avoids OOM)
  AGENT_MEM_TOOL_USES_RETENTION_DAYS: string;     // 0 = keep tool_uses forever; N = at worker start, drop rows older than N days that are linked to an observation
  AGENT_MEM_WORKER_AUTOSTART: string;
  AGENT_MEM_PROJECT_NAME_SOURCE: string;
}

export class SettingsDefaultsManager {
  private static readonly DEFAULTS: SettingsDefaults = {
    AGENT_MEM_MEMORY_SEARCH_HOOK_ENABLED: 'true',
    AGENT_MEM_MEMORY_INSTRUCTIONS_ENABLED: 'true',
    // Explicit JSON [{path, project, platformSource?}]. Empty means no files imported.
    AGENT_MEM_MEMORY_WATCH_ROOTS: '',
    AGENT_MEM_MODEL: 'claude-haiku-4-5-20251001',
    AGENT_MEM_CONTEXT_OBSERVATIONS: '50',
    AGENT_MEM_SESSION_START_INCLUDE_ALL_SOURCES: 'false',
    AGENT_MEM_WORKER_PORT: String(38700 + ((process.getuid?.() ?? 77) % 100)),
    AGENT_MEM_WORKER_HOST: '127.0.0.1',
    AGENT_MEM_ALLOWED_ORIGINS: '',  // Comma-separated browser origins allowed to call the worker
                                     // cross-origin besides http://localhost:* / http://127.0.0.1:*.
                                     // Their host names also pass the DNS-rebinding Host check.
    AGENT_MEM_PUBLIC_URL: '',  // Browser-reachable base for the live-view URL when the
                                // worker runs behind a port-forward (e.g.
                                // https://38700.host.<user>.<domain>). Empty => localhost.
    AGENT_MEM_API_TIMEOUT_MS: String(getTimeout(HOOK_TIMEOUTS.API_REQUEST)),
    AGENT_MEM_SESSION_INIT_TIMEOUT_MS: String(defaultSessionInitRequestTimeoutMs()),  // 10s; 7s on Windows, whose hook start-up the budget never sees
    // Worker idle exit (opt-in; minimum 60): after this many seconds with no
    // session activity, no queued work, no open or recent requests and no AI
    // interaction, the worker shuts itself down through the graceful stop
    // sequence (shutdown_reason 'idle'). The next hook that reads memory
    // starts it again. Never armed with AGENT_MEM_WORKER_AUTOSTART=false or
    // while transcript watches run.
    AGENT_MEM_IDLE_EXIT_SEC: '0',
    AGENT_MEM_SKIP_TOOLS: 'ListMcpResourcesTool,SlashCommand,Skill,TodoWrite,AskUserQuestion',
    AGENT_MEM_SKIP_BASH_PATTERNS: '',  // Regex matched against a shell command (Bash; Codex exec_command); when it matches, the observation is skipped. Empty = capture every command. Use alternation for several patterns, e.g. ^(ls|cat|pwd)\b
    AGENT_MEM_SKIP_SUBAGENT_OBSERVATIONS: 'false',  // #2736 — default off preserves current behavior; set 'true' to skip every subagent observation (recommended for heavy Dynamic Workflows users)
    AGENT_MEM_SKIP_AGENT_TYPES: '',                 // #2736 — default empty preserves current behavior; recommended value 'workflow-subagent' to drop Dynamic Workflows fan-out noise
    AGENT_MEM_CAPTURE_ADVISOR_CALLS: 'false',       // #3165 — opt-in: the Stop hook scans the transcript's tail for advisor calls and stores the advice locally (worker runtime only)
    // Deliberate divergence from the installer prompt: the interactive
    // provider prompt defaults to 'cmem' (the hosted observer), but headless
    // installs land here — no delivered key exists headlessly, so the settings
    // default stays 'claude'.
    AGENT_MEM_PROVIDER: 'claude',
    AGENT_MEM_CODEX_MODEL: '', // Empty uses the Codex default model.
    AGENT_MEM_CODEX_PATH: 'codex',
    AGENT_MEM_CODEX_REASONING_EFFORT: 'low',
    AGENT_MEM_CODEX_MAX_CONCURRENT_AGENTS: '2',
    AGENT_MEM_CODEX_OBSERVATION_BATCH_SIZE: '8',
    AGENT_MEM_CODEX_OBSERVATION_BATCH_MAX_CHARS: '32000',
    AGENT_MEM_CLAUDE_AUTH_METHOD: 'subscription',  // Default to logged-in Claude SDK auth (not API key)
    AGENT_MEM_GEMINI_API_KEY: '',  // Empty by default, can be set via UI or env
    AGENT_MEM_GEMINI_API_KEYS: '',  // Optional extra keys (newline/comma separated). Rotates on rate_limit/quota_exhausted/auth_invalid — see src/shared/api-key-pool.ts.
    AGENT_MEM_GEMINI_MODEL: 'gemini-flash-latest',  // Google-maintained alias → current GA Flash model (stays valid for new API keys)
    AGENT_MEM_GEMINI_RATE_LIMITING_ENABLED: 'true',  // Rate limiting ON by default for free tier users
    AGENT_MEM_OPENROUTER_API_KEY: '',  // Empty by default, can be set via UI or env
    AGENT_MEM_OPENROUTER_API_KEYS: '',  // Optional extra keys (newline/comma separated). Rotates on rate_limit/quota_exhausted/auth_invalid — see src/shared/api-key-pool.ts.
    // Default OpenRouter model (free tier). The same id is hard-coded in
    // src/ui/viewer/constants/settings.ts (DEFAULT_SETTINGS) and three times in
    // openclaw/install.sh (settings defaults, openrouter override, completion
    // summary); tests/shared/settings-defaults-manager.test.ts keeps them equal.
    // Changing it strands installs that were seeded with the old id: add that
    // id to RETIRED_OPENROUTER_DEFAULT_MODELS.
    AGENT_MEM_OPENROUTER_MODEL: 'cohere/north-mini-code:free',
    AGENT_MEM_OPENROUTER_BASE_URL: '',  // #2382/#2590/#2622/#2393 — optional OpenAI-compatible base URL (e.g. https://api.deepseek.com, http://localhost:1234/v1). Empty = default OpenRouter endpoint.
    AGENT_MEM_OPENROUTER_TEMPERATURE: '',
    AGENT_MEM_OPENROUTER_SITE_URL: '',  // Optional: for OpenRouter analytics
    AGENT_MEM_OPENROUTER_APP_NAME: 'agent-mem',  // App name for OpenRouter analytics
    // JSON object of provider-specific request fields, e.g. {"reasoning":{"enabled":false}}.
    // Settings file or env only (never the HTTP settings API); never sent to the cmem gateway.
    AGENT_MEM_OPENROUTER_EXTRA_BODY: '',
    AGENT_MEM_OPENROUTER_REASONING_EFFORT: '',  // none | minimal | low | medium | high. Empty sends nothing. openrouter.ai only.
    AGENT_MEM_OPENAI_COMPAT_PRESET: '',  // Named endpoint preset for the openai-compatible provider (nvidia-nim, deepseek, groq, together, vllm, ollama, lmstudio). Empty = 'custom', configure the base URL by hand.
    AGENT_MEM_OPENAI_COMPAT_API_KEY: '',  // Key for the openai-compatible provider. Never shares the OpenRouter key or its attribution headers.
    AGENT_MEM_OPENAI_COMPAT_API_KEYS: '',  // Optional extra keys (newline/comma separated) for the openai-compatible provider.
    AGENT_MEM_OPENAI_COMPAT_BASE_URL: '',  // OpenAI-compatible base URL, e.g. https://integrate.api.nvidia.com/v1. Overrides the preset's base URL when set.
    AGENT_MEM_OPENAI_COMPAT_MODEL: '',  // Model id passed verbatim. Empty = the preset's default model.
    AGENT_MEM_QUOTA_FALLBACK_PROVIDER: 'claude',  // 'claude' (the Anthropic plan; '' means this too) | 'gemini' | 'openrouter' | 'openai-compatible' | 'off': where observer work goes while the selected provider cannot serve (spent allowance, rate limit or over capacity past its retries, outage, repeated unusable replies). Claude is used only when a Claude login or key exists
    AGENT_MEM_QUOTA_FALLBACK_MODEL: '',     // Claude model for a Claude fallback run; '' = AGENT_MEM_MODEL and tier routing. Ignored for other fallbacks (only ClaudeProvider reads modelOverride)
    AGENT_MEM_QUOTA_THRESHOLD_FIVE_HOUR: '0.95',          // Quota guard (#4230): subscription observer stops at this utilization of the window. A provider rejection always stops it
    AGENT_MEM_QUOTA_THRESHOLD_SEVEN_DAY: '0.93',
    AGENT_MEM_QUOTA_THRESHOLD_SEVEN_DAY_OPUS: '0.93',
    AGENT_MEM_QUOTA_THRESHOLD_SEVEN_DAY_SONNET: '0.92',
    AGENT_MEM_QUOTA_THRESHOLD_OVERAGE: '0.95',
    AGENT_MEM_DATA_DIR: join(homedir(), '.agent-mem'),
    AGENT_MEM_LOG_LEVEL: 'INFO',
    AGENT_MEM_PYTHON_VERSION: '3.13',
    CLAUDE_CODE_PATH: '', // Empty means auto-detect via 'which claude'
    AGENT_MEM_CLAUDE_CONFIG_DIR: '', // #2753 — override CLAUDE_CONFIG_DIR for the keychain lookup + SDK subprocess only; empty = fall through to process.env.CLAUDE_CONFIG_DIR/default
    AGENT_MEM_OBSERVER_CLAUDE_CONFIG_DIR: '', // #4689 — transcript-only CLAUDE_CONFIG_DIR for the SDK subprocess (out of ~/.claude/projects); credentials stay on the default profile; only honored when AGENT_MEM_CLAUDE_CONFIG_DIR is empty
    AGENT_MEM_MODE: 'code', // Default mode profile
    AGENT_MEM_CONTEXT_SHOW_READ_TOKENS: 'false',
    AGENT_MEM_CONTEXT_SHOW_WORK_TOKENS: 'false',
    AGENT_MEM_CONTEXT_SHOW_SAVINGS_AMOUNT: 'false',
    AGENT_MEM_CONTEXT_SHOW_SAVINGS_PERCENT: 'true',
    AGENT_MEM_CONTEXT_OBSERVATION_TYPES: '',  // Comma-separated observation types to inject. Empty = every type in the active mode
    AGENT_MEM_CONTEXT_OBSERVATION_CONCEPTS: '',  // Comma-separated observation concepts to inject. Empty = every concept in the active mode
    AGENT_MEM_CONTEXT_FULL_COUNT: '0',
    AGENT_MEM_CONTEXT_FULL_FIELD: 'narrative',
    AGENT_MEM_CONTEXT_SESSION_COUNT: '10',
    AGENT_MEM_CONTEXT_SHOW_LAST_SUMMARY: 'true',
    AGENT_MEM_CONTEXT_SHOW_LAST_MESSAGE: 'false',
    AGENT_MEM_CONTEXT_MAIN_AGENT_ONLY: 'true',
    AGENT_MEM_REINFORCE_ALPHA: '0',  // ACT-R reinforcement weight for SessionStart ranking. 0 = off (the N most recent observations, unchanged); >0 lets re-confirmed older observations climb into the window
    AGENT_MEM_CONTEXT_SHOW_TERMINAL_OUTPUT: 'true',
    AGENT_MEM_WELCOME_HINT_ENABLED: 'true',
    AGENT_MEM_WORK_STATE_ENABLED: 'true',  // 'false' = no work-state section at SessionStart and no work_state_* MCP tools, for hosts that track work their own way
    AGENT_MEM_FILE_READ_GATE_ENABLED: 'true',  // 'false' = never block a full-file Read; the file's observation timeline is still added as context
    AGENT_MEM_FOLDER_CLAUDEMD_ENABLED: 'false',
    AGENT_MEM_FOLDER_USE_LOCAL_MD: 'false',  // When true, writes to CLAUDE.local.md instead of CLAUDE.md
    AGENT_MEM_TRANSCRIPTS_ENABLED: 'true',
    AGENT_MEM_TRANSCRIPTS_CONFIG_PATH: join(homedir(), '.agent-mem', 'transcript-watch.json'),
    AGENT_MEM_CODEX_TRANSCRIPT_INGESTION: 'false',
    // Codex subagent rollouts through the transcript watch: each one's tool
    // calls are new observer spend (the gateway allowance, or the user's own
    // plan), so capture is opt-in (Wave 3 gate R4-5).
    AGENT_MEM_CODEX_SUBAGENT_INGESTION: 'false',
    AGENT_MEM_MAX_CONCURRENT_AGENTS: '2',  // Max concurrent Claude SDK agent subprocesses
    AGENT_MEM_OBSERVER_MAX_CONVERSATION_CHARS: '400000',  // Retire an observer conversation past this size and start a fresh generation (#3800)
    AGENT_MEM_OBSERVER_CONTEXT_WINDOW: '',  // Observer model context window in tokens; '' = resolve it (OpenRouter catalogue, Gemini/Claude maps). Lowers the budget above to half the window (#3625)
    AGENT_MEM_OBSERVER_MAX_OUTPUT_TOKENS: '4096',  // max_tokens / max_completion_tokens / Gemini maxOutputTokens on every HTTP observer request (#3868)
    AGENT_MEM_OBSERVE_BARE_PROMPTS: 'false',  // 'true' restores one observer call per user prompt; 'false' carries the prompt on the next tool event's call
    AGENT_MEM_HOOK_FAIL_LOUD_THRESHOLD: '3',  // After N consecutive worker-unreachable hook invocations, show the worker-outage notice once per session (never blocks; plan-17)
    AGENT_MEM_REDACT_ENABLED: 'false',                   // Opt-in auto-redaction of common secret patterns (see docs/public/usage/auto-redaction.mdx)
    AGENT_MEM_REDACT_DISABLED_BUILTINS: '',              // CSV of built-in pattern names to disable, e.g. 'jwt,slack_token'
    AGENT_MEM_REDACT_CUSTOM_PATTERNS: '[]',              // JSON array of { name, regex } objects
    AGENT_MEM_REDACT_LOG_MATCHES: 'false',               // Log pattern,count per invocation (no payload)
    AGENT_MEM_EXCLUDED_PROJECTS: '',  // Comma-separated glob patterns for excluded project paths
    AGENT_MEM_PROJECT_ENVIRONMENTS: '[]',  // JSON array of {"name","patterns"}: directories matching an environment's globs share one project named after it
    AGENT_MEM_FOLDER_MD_EXCLUDE: '[]',  // JSON array of folder paths to exclude from CLAUDE.md generation
    AGENT_MEM_FOLDER_MD_SKELETON_DENYLIST: '[]',  // #2400 — JSON array of glob patterns; when a folder matches AND its generated CLAUDE.md would be empty/skeleton, skip injection (avoids polluting non-content dirs with empty skeletons). Default [] preserves existing behavior.
    AGENT_MEM_SEMANTIC_INJECT: 'false',             // Inject relevant past observations on every UserPromptSubmit (experimental, disabled by default)
    AGENT_MEM_SEMANTIC_INJECT_LIMIT: '5',           // Top-N most relevant observations to inject per prompt
    AGENT_MEM_SEMANTIC_INJECT_FORMAT: 'narrative',  // 'narrative' = title + full narrative per match; 'index' = id + title + subtitle, expanded via get_observations
    AGENT_MEM_TIER_ROUTING_ENABLED: 'true',         // Route observations to models by complexity
    AGENT_MEM_TIER_SIMPLE_MODEL: 'haiku', // Portable tier alias — works across Direct API, Bedrock, Vertex, Azure (see #1463)
    AGENT_MEM_TIER_SUMMARY_MODEL: '',                // Empty = use default model for summaries
    AGENT_MEM_TIER_FAST_MODEL: 'haiku',              // #2289 — $TIER:fast resolves here (portable alias)
    AGENT_MEM_TIER_SMART_MODEL: 'sonnet',            // #2289 — $TIER:smart resolves here (portable alias)
    AGENT_MEM_CHROMA_ENABLED: 'true',         // Set to 'false' to disable Chroma and use SQLite-only search
    AGENT_MEM_CHROMA_MODE: 'local',           // 'local' uses persistent chroma-mcp via uvx, 'remote' connects to existing server
    AGENT_MEM_CHROMA_HOST: '127.0.0.1',
    AGENT_MEM_CHROMA_PORT: '8000',
    AGENT_MEM_CHROMA_SSL: 'false',
    AGENT_MEM_CHROMA_API_KEY: '',
    AGENT_MEM_CHROMA_TENANT: 'default_tenant',
    AGENT_MEM_CHROMA_DATABASE: 'default_database',
    AGENT_MEM_CHROMA_PREWARM_TIMEOUT_MS: '120000',
    AGENT_MEM_CHROMA_MUTATION_TIMEOUT_MS: '600000', // Chroma embedding/index writes can exceed the MCP SDK's 60s default
    AGENT_MEM_CHROMA_MAX_PENDING_MUTATIONS: '5000', // Bound burst imports without changing normal live indexing
    // Embedding function used when creating the Chroma collection. 'default' is
    // the local all-MiniLM-L6-v2 (English-tuned). The pinned chroma-mcp also
    // accepts 'openai', 'cohere', 'jina', 'voyageai' and 'roboflow'; those are
    // API-backed, need the vendor's API key in the environment, and send your
    // memory text to that vendor. Any other value is rejected. Applies to new
    // collections only — changing it requires re-indexing.
    AGENT_MEM_CHROMA_EMBEDDING_FUNCTION: 'default',
    AGENT_MEM_CHROMA_UVX_PATH: '',            // Empty = search uv's install folders, then PATH (#4195)
    // Worker-native cloud sync: credentials come from cmem.ai → Connect.
    AGENT_MEM_CLOUD_SYNC_TOKEN: '',
    AGENT_MEM_CLOUD_SYNC_USER_ID: '',
    AGENT_MEM_CLOUD_SYNC_HUB_URL: '',  // sync-hub base URL (e.g. https://sync.cmem.ai). Empty = sync OFF
    AGENT_MEM_CLOUD_SYNC_DEVICE_ID: '',      // Minted at first CloudSync start, then persisted back here
    AGENT_MEM_CLOUD_SYNC_DEVICE_NAME: hostname(),  // Human-readable label for the cmem.ai Devices panel
    AGENT_MEM_CLOUD_SYNC_WS: 'true',  // Live updates (Supabase Realtime `advance` broadcasts). 'false' disables live updates — sync stays fully correct, just poll-latency (prime directive #2)
    AGENT_MEM_CLOUD_SYNC_CONTENT_BATCH_SIZE: '40',  // Drain page size; 200-op content pushes timed out under hub projection_busy
    AGENT_MEM_CLOUD_SYNC_REQUEST_TIMEOUT_MS: '90000',  // Content-push AbortSignal; matches hub PROJECTION_LEASE_MS (90s)
    AGENT_MEM_LLM_TIMEOUT_MS: String(DEFAULT_LLM_TIMEOUT_MS),  // Per-attempt deadline for non-streamed observer requests (retry.ts); streamed OpenRouter/OpenAI-compatible requests use a 90s idle timeout + 300s cap (streamed-chat-completion.ts)
    AGENT_MEM_FIELD_OPTIMIZE_TIMEOUT_MS: String(DEFAULT_LLM_TIMEOUT_MS),  // Oversized-field condensation deadline (field-optimizer.ts); a request to the same backend, so the same deadline
    // Observation TV remote broadcast. EMPTY = OFF: the read-only guard is not
    // mounted and the worker behaves exactly as before. Set (with a non-loopback
    // AGENT_MEM_WORKER_HOST) to expose ONLY /tv, /tv.html, /stream and
    // GET /api/observations to holders of this secret. Mint with:
    //   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
    AGENT_MEM_TV_TOKEN: '',
    // agent-mem sign-in funnel state: all empty until the installer's
    // browser-login step writes them.
    AGENT_MEM_PRO_TRIAL_EMAIL: '',     // Email the sign-in link was sent to (don't-re-nag marker)
    AGENT_MEM_PRO_TRIAL_AT: '',        // ISO timestamp of the last sign-in link send
    AGENT_MEM_PRO_TRIAL_STATE: '',     // 'link_sent' (started, credentials never picked up) | 'active' (done)
    AGENT_MEM_PRO_TRIAL_ENDS_AT: '',   // ISO date the free trial ends (from poll trial.ends_at); '' when absent
    AGENT_MEM_PRO_PLAN: '',            // 'trial' | 'pro' | 'none' — plan reported by the poll on ready
    AGENT_MEM_PRO_FALLBACK_AT: '',     // ISO timestamp when the cmem gateway terminally rejected the delivered key and memory fell back to the Anthropic plan; '' = no fallback. Event-driven only (never set from trial dates); cleared by a successful gateway response or fresh installer key material.
    AGENT_MEM_PRO_FALLBACK_MESSAGE: '', // The gateway's message for that rejection ('' = plan-neutral notice copy)
    AGENT_MEM_PRO_FALLBACK_ACTION: '',  // The gateway's "what to do" for that rejection
    AGENT_MEM_PRO_FALLBACK_URL: '',     // The gateway's link for that rejection ('' = the cmem.ai/pro renewal link)
    AGENT_MEM_PRO_MEMORY_KEY: '',       // One-shot browser-pairing memory key, staged until provider selection (settings.json is chmod 0600 by the installer)
    AGENT_MEM_PRO_MEMORY_BASE_URL: '',  // Backend-supplied endpoint paired with AGENT_MEM_PRO_MEMORY_KEY
    AGENT_MEM_PRO_MEMORY_MODEL: '',     // Backend-supplied model paired with AGENT_MEM_PRO_MEMORY_KEY
    AGENT_MEM_TELEGRAM_ENABLED: 'true',
    AGENT_MEM_TELEGRAM_BOT_TOKEN: '',
    AGENT_MEM_TELEGRAM_CHAT_ID: '',
    AGENT_MEM_TELEGRAM_WRAPUPS_ENABLED: 'true', // Session-end wrap-ups require an explicit project route before sending.
    AGENT_MEM_TELEGRAM_OBSERVATION_ALERTS_ENABLED: 'false', // Existing per-observation Telegram alerts are opt-in.
    AGENT_MEM_TELEGRAM_WRAPUP_ROUTES: '{}', // JSON project-to-Telegram-route map; entries may carry bot-token overrides.
    AGENT_MEM_TELEGRAM_TRIGGER_TYPES: 'security_alert,sensitive',
    AGENT_MEM_TELEGRAM_TRIGGER_CONCEPTS: '',
    AGENT_MEM_GROK_BOT_AWARENESS_ENABLED: 'true',
    // Pilot agents: LFG + Orifice. Empty list = no writes.
    AGENT_MEM_GROK_BOT_AWARENESS_AGENT_IDS: '521e962d-2ec3-4488-bfbc-54d5209ce118,95601360-61f7-4fd9-bb3a-2c976b2b85c0',
    AGENT_MEM_GROK_BOT_AWARENESS_TRIGGER_TYPES: 'decision,bugfix,security_alert,sensitive',
    AGENT_MEM_GROK_BOT_AWARENESS_TRIGGER_CONCEPTS: '',
    // Optional brainbeat webhook: awareness-trigger matches are POSTed here
    // (off while empty). File/env only; both are masked on GET /api/settings.
    AGENT_MEM_GROK_BOT_WEBHOOK_URL: '',
    AGENT_MEM_GROK_BOT_WEBHOOK_SECRET: '',
    // Live Grok Bot Memory INDEX. Worker writes zz-agent-mem-inject.md as
    // observations land. Default on; no-op when no Grok Bot seats exist.
    AGENT_MEM_GROK_BOT_INJECT_ENABLED: 'true',
    AGENT_MEM_GROK_BOT_INJECT_AGENT_IDS: '*',
    AGENT_MEM_GROK_BOT_INJECT_TIER: 'episode',
    AGENT_MEM_GROK_BOT_INJECT_WINDOW: '80',
    AGENT_MEM_GROK_BOT_INJECT_FALLBACK: 'house',
    AGENT_MEM_GROK_BOT_INJECT_PLATFORM_SOURCE: '',
    AGENT_MEM_GROK_BOT_INJECT_PROJECTS_BY_AGENT: '',
    AGENT_MEM_GROK_BOT_INJECT_MAX_LINE_CHARS: '160',
    AGENT_MEM_GROK_BOT_INJECT_DEBOUNCE_MS: '1500',
    AGENT_MEM_GROK_BOT_INJECT_STANDING_LINE: '',
    AGENT_MEM_CCS_ALIGN_ENABLED: 'true',
    AGENT_MEM_CCS_ALIGN_VIEWER_IDS: 'ccs-align',
    // Copy of the Grok needle list (D6). Same episodic needles, seat-owned cache.
    AGENT_MEM_CCS_ALIGN_TRIGGER_TYPES: 'decision,bugfix,security_alert,sensitive',
    // Phase 2 rules-shadow patch stays a Prioritizer flag, not a silent /do (D8).
    AGENT_MEM_CCS_ALIGN_PATCH_SHADOWS: 'false',
    AGENT_MEM_QUEUE_ENGINE: 'sqlite',
    AGENT_MEM_REDIS_URL: '',
    AGENT_MEM_REDIS_HOST: '127.0.0.1',
    AGENT_MEM_REDIS_PORT: '6379',
    AGENT_MEM_REDIS_MODE: 'external',
    AGENT_MEM_QUEUE_REDIS_PREFIX: `agent_mem_${process.env.AGENT_MEM_WORKER_PORT ?? String(38700 + ((process.getuid?.() ?? 77) % 100))}`,
    AGENT_MEM_AUTH_MODE: 'api-key',
    AGENT_MEM_RUNTIME: 'worker',
    // Phase 1a (cmem-sdk rename): canonical server settings keys. Hooks read
    // these first; the legacy `*_BETA_*` defaults below remain so existing
    // settings.json files still resolve correctly.
    AGENT_MEM_SERVER_URL: `http://127.0.0.1:${process.env.AGENT_MEM_SERVER_PORT ?? String(38877 + ((process.getuid?.() ?? 77) % 100))}`,  // Default server runtime URL — UID-derived for multi-account isolation
    AGENT_MEM_SERVER_API_KEY: '',                          // Local hook API key, populated by installer when runtime=server
    AGENT_MEM_SERVER_PROJECT_ID: '',                       // Default Postgres project_id used by hooks when runtime=server
    AGENT_MEM_SERVER_BETA_URL: `http://127.0.0.1:${process.env.AGENT_MEM_SERVER_PORT ?? String(38877 + ((process.getuid?.() ?? 77) % 100))}`,  // Legacy server-beta runtime URL — UID-derived for multi-account isolation
    AGENT_MEM_SERVER_BETA_API_KEY: '',                     // Legacy local hook API key (read as fallback when AGENT_MEM_SERVER_API_KEY unset)
    AGENT_MEM_SERVER_BETA_PROJECT_ID: '',                  // Legacy Postgres project_id (read as fallback when AGENT_MEM_SERVER_PROJECT_ID unset)
    AGENT_MEM_DEDUP_ENABLED: 'false',                      // #3038 — opt-in; Tier-0 exact auto-merge + Tier-1 review-only candidates
    AGENT_MEM_DEDUP_COSINE_THRESHOLD: '0.80',             // empirical near-dup sweet spot for short titles (F1≈0.95)
    AGENT_MEM_DEDUP_IDF_VETO_DF: '10',                   // token in <=10 project records vetoes the merge (Fellegi-Sunter blocking key)
    AGENT_MEM_DEDUP_MIN_SHARED_TOKENS: '2',             // >=2 shared tokens before cosine (kills sparse-vector noise)
    AGENT_MEM_DEDUP_MIN_PROJECT_DOCS: '10',            // cold-start gate: IDF unreliable below ~10 docs/project
    AGENT_MEM_DEDUP_MAX_SCAN: '2000',                  // per-insert candidate-scan cap (logged when exceeded)
    AGENT_MEM_DEDUP_MAX_BACKFILL_ROWS: '50000',        // dedup-scan skips a project with more rows than this (memory safety)
    AGENT_MEM_TOOL_USES_RETENTION_DAYS: '0',           // 0 = keep forever (default); N = purge linked tool_uses older than N days at worker start
    AGENT_MEM_WORKER_AUTOSTART: 'true',                    // 'false' = the worker is managed externally: hooks, the MCP server and `start` use a running worker but never launch, kill or recycle one.
    AGENT_MEM_PROJECT_NAME_SOURCE: 'path',                 // 'path' (default) = folder/git-root basename; 'git-remote' = stable org/repo slug from the git `origin` URL (survives directory renames). Opt-in; default preserves existing behavior.
  };

  static getAllDefaults(): SettingsDefaults {
    return { ...this.DEFAULTS };
  }

  static get(key: keyof SettingsDefaults): string {
    const value = process.env[key] ?? this.DEFAULTS[key];
    if (key === 'AGENT_MEM_WORKER_HOST') {
      return this.normalizeWorkerHost(value);
    }
    return value;
  }

  // 'localhost' resolves IPv6-first on modern Windows resolvers while
  // server.listen(port, 'localhost') binds ::1 only, so the hook client and
  // the worker can land on different loopback families (#2992). Pin the
  // documented IPv4 loopback so every consumer of the setting agrees.
  private static normalizeWorkerHost(host: string): string {
    return host === 'localhost' ? '127.0.0.1' : host;
  }

  private static finalizeSettings(settings: SettingsDefaults, applyEnvOverrides: boolean): SettingsDefaults {
    const result = applyEnvOverrides ? this.applyEnvOverrides(settings) : settings;
    result.AGENT_MEM_WORKER_HOST = this.normalizeWorkerHost(result.AGENT_MEM_WORKER_HOST);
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
            // A fresh file already holds the raised deadlines: nothing to move.
            for (const raised of RAISED_DEADLINE_DEFAULTS) markRaisedDefaultDone(settingsPath, raised);
            // stderr, never stdout: this fires on the first boot in a fresh data
            // dir, and CLI commands like `start` promise machine-readable JSON
            // on stdout to the hook framework.
            console.warn('[SETTINGS] Created settings file with defaults:', settingsPath);
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to create settings file, using in-memory defaults:', settingsPath, error instanceof Error ? error.message : String(error));
          }
        }
        return this.finalizeSettings(defaults, applyEnvOverrides);
      }

      const settingsData = readFileSync(settingsPath, 'utf-8');
      const settings = parseJsonWithBom<Record<string, any>>(settingsData);

      // Where agent-mem's keys live: the same rule every settings writer uses
      // (settings-document.ts), so a value written anywhere is read back here.
      const settingsRoot: Record<string, any> = settingsTarget(settings);
      const hasNestedEnv = settingsRoot !== settings;
      // Settings files written by upstream claude-mem use CLAUDE_MEM_* keys; they
      // fill in any AGENT_MEM_* key the file does not set.
      let flatSettings: Record<string, any> = withLegacySettingKeys(settingsRoot);
      // Stale root AGENT_MEM_* copies beside a wrapped document are not the
      // user's peers: they are never kept, and never block the flatten below.
      const writableRoot = withoutStaleRootCopies(settings);
      const hasPeerRootKeys = hasNestedEnv && Object.keys(writableRoot).some((key) => key !== 'env');
      if (hasNestedEnv) {
        // A legacy file containing only `{ env: {...} }` can be flattened
        // safely. If it also contains peer root keys (hooks, permissions,
        // theme, etc.), retain the wrapper: flattening would destroy user data.
        if (!hasPeerRootKeys && !options.readOnly) {
          try {
            writeJsonFileAtomic(settingsPath, flatSettings, { mode: 0o600 });
            // stderr, never stdout — same JSON-on-stdout contract as above.
            console.warn('[SETTINGS] Migrated settings file from nested to flat schema:', settingsPath);
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to auto-migrate settings file:', settingsPath, error instanceof Error ? error.message : String(error));
            // Continue with in-memory migration even if write fails
          }
        }
      }

      if (flatSettings.AGENT_MEM_TELEGRAM_TRIGGER_TYPES === LEGACY_TELEGRAM_TRIGGER_TYPES) {
        flatSettings = {
          ...flatSettings,
          AGENT_MEM_TELEGRAM_TRIGGER_TYPES: this.DEFAULTS.AGENT_MEM_TELEGRAM_TRIGGER_TYPES,
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            // stderr, never stdout — same JSON-on-stdout contract as above.
            console.warn('[SETTINGS] Migrated Telegram trigger types off the legacy default:', settingsPath);
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to migrate Telegram trigger types:', settingsPath, error instanceof Error ? error.message : String(error));
            // Continue with the in-memory migration even if the write fails
          }
        }
      }

      if (hasRetiredOpenRouterDefault(flatSettings)) {
        const retiredModel = String(flatSettings.AGENT_MEM_OPENROUTER_MODEL).trim();
        flatSettings = {
          ...flatSettings,
          AGENT_MEM_OPENROUTER_MODEL: this.DEFAULTS.AGENT_MEM_OPENROUTER_MODEL,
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
              `[SETTINGS] Migrated OpenRouter model off the retired default ${retiredModel} to ${this.DEFAULTS.AGENT_MEM_OPENROUTER_MODEL}:`,
              settingsPath,
            );
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to migrate the retired OpenRouter model:', settingsPath, error instanceof Error ? error.message : String(error));
            // Continue with the in-memory migration even if the write fails
          }
        }
      }

      const rewrittenHubUrl = migratedCloudSyncHubUrl(flatSettings.AGENT_MEM_CLOUD_SYNC_HUB_URL);
      if (rewrittenHubUrl !== null) {
        flatSettings = {
          ...flatSettings,
          AGENT_MEM_CLOUD_SYNC_HUB_URL: rewrittenHubUrl,
        };

        if (!options.readOnly) {
          try {
            writeJsonFileAtomic(
              settingsPath,
              hasPeerRootKeys ? { ...writableRoot, env: flatSettings } : flatSettings,
              { mode: 0o600 },
            );
            console.warn('[SETTINGS] Migrated cloud sync hub URL to', rewrittenHubUrl, 'from a retired hub host:', settingsPath);
          } catch (error: unknown) {
            console.warn('[SETTINGS] Failed to migrate cloud sync hub URL:', settingsPath, error instanceof Error ? error.message : String(error));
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
            // stderr, never stdout — same JSON-on-stdout contract as above.
            console.warn(
              `[SETTINGS] Migrated ${raised.key} off the old ${raised.legacy}ms default to ${this.DEFAULTS[raised.key]}ms:`,
              settingsPath,
            );
          } catch (error: unknown) {
            // Continue with the in-memory migration even if the write fails; with
            // no marker, the next load tries the rewrite again.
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
