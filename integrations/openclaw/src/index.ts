import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep, win32 } from "node:path";


interface PluginLogger {
  debug?: (message: string) => void;
  info: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

interface PluginServiceContext {
  config: Record<string, unknown>;
  workspaceDir?: string;
  stateDir: string;
  logger: PluginLogger;
}

interface PluginCommandContext {
  senderId?: string;
  channel: string;
  isAuthorizedSender: boolean;
  args?: string;
  commandBody: string;
  config: Record<string, unknown>;
}

type PluginCommandResult = string | { text: string } | { text: string; format?: string };

interface BeforeAgentStartEvent {
  prompt?: string;
}

interface BeforePromptBuildEvent {
  prompt: string;
  messages: unknown[];
}

interface BeforePromptBuildResult {
  systemPrompt?: string;
  prependContext?: string;
  prependSystemContext?: string;
  appendSystemContext?: string;
}

interface AfterToolCallEvent {
  toolName: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: string;
}

const CAPTURE_TOOL_NAMES = new Map([
  ["read", "Read"],
  ["write", "Write"],
  ["edit", "Edit"],
]);

interface AgentEndEvent {
  messages?: Array<{
    role: string;
    content: string | Array<{ type: string; text?: string }>;
  }>;
}

interface SessionStartEvent {
  sessionId: string;
  resumedFrom?: string;
}

interface AfterCompactionEvent {
  messageCount: number;
  tokenCount?: number;
  compactedCount: number;
}

interface SessionEndEvent {
  sessionId: string;
  messageCount: number;
  durationMs?: number;
}

interface MessageReceivedEvent {
  from: string;
  content: string;
  timestamp?: number;
  metadata?: Record<string, unknown>;
}

interface EventContext {
  sessionKey?: string;
  workspaceDir?: string;
  agentId?: string;
}

interface MessageContext {
  channelId: string;
  accountId?: string;
  conversationId?: string;
}

type EventCallback<T> = (event: T, ctx: EventContext) => void | Promise<void>;
type PromptBuildCallback = (event: BeforePromptBuildEvent, ctx: EventContext) => BeforePromptBuildResult | Promise<BeforePromptBuildResult | void> | void;
type MessageEventCallback<T> = (event: T, ctx: MessageContext) => void | Promise<void>;

interface OpenClawPluginApi {
  id: string;
  name: string;
  version?: string;
  source: string;
  config: Record<string, unknown>;
  pluginConfig?: Record<string, unknown>;
  logger: PluginLogger;
  registerService: (service: {
    id: string;
    start: (ctx: PluginServiceContext) => void | Promise<void>;
    stop?: (ctx: PluginServiceContext) => void | Promise<void>;
  }) => void;
  registerCommand: (command: {
    name: string;
    description: string;
    acceptsArgs?: boolean;
    requireAuth?: boolean;
    handler: (ctx: PluginCommandContext) => PluginCommandResult | Promise<PluginCommandResult>;
  }) => void;
  on: ((event: "before_prompt_build", callback: PromptBuildCallback) => void) &
      ((event: "before_agent_start", callback: EventCallback<BeforeAgentStartEvent>) => void) &
      ((event: "after_tool_call", callback: EventCallback<AfterToolCallEvent>) => void) &
      ((event: "agent_end", callback: EventCallback<AgentEndEvent>) => void) &
      ((event: "session_start", callback: EventCallback<SessionStartEvent>) => void) &
      ((event: "session_end", callback: EventCallback<SessionEndEvent>) => void) &
      ((event: "message_received", callback: MessageEventCallback<MessageReceivedEvent>) => void) &
      ((event: "after_compaction", callback: EventCallback<AfterCompactionEvent>) => void) &
      ((event: "gateway_start", callback: EventCallback<Record<string, never>>) => void);
  runtime: {
    channel: Record<string, Record<string, (...args: any[]) => Promise<any>>>;
  };
}

interface ObservationSSEPayload {
  id: number;
  memory_session_id: string;
  session_id: string;
  type: string;
  title: string | null;
  subtitle: string | null;
  text: string | null;
  narrative: string | null;
  facts: string | null;
  concepts: string | null;
  files_read: string | null;
  files_modified: string | null;
  project: string | null;
  prompt_number: number;
  created_at_epoch: number;
}

interface SSENewObservationEvent {
  type: "new_observation";
  observation: ObservationSSEPayload;
  timestamp: number;
}

type ConnectionState = "disconnected" | "connected" | "reconnecting";

const DETAILED_FEED_TYPES = new Set(["security_alert", "security_note", "sensitive", "bugfix", "decision"]);
const COMPACT_FEED_MAX_CHARS = 900;
const DETAILED_FEED_MAX_CHARS = 2200;
const DETAILED_FACT_LIMIT = 5;

interface FeedEmojiConfig {
  primary?: string;
  claudeCode?: string;
  claudeCodeLabel?: string;
  default?: string;
  agents?: Record<string, string>;
}

interface MemIndexPluginConfig {
  syncMemoryFile?: boolean;
  syncMemoryFileExclude?: string[];
  project?: string;
  workerPort?: number;
  workerHost?: string;
  observationFeed?: {
    enabled?: boolean;
    channel?: string;
    to?: string;
    botToken?: string;
    emojis?: FeedEmojiConfig;
  };
}

const MAX_SSE_BUFFER_SIZE = 1024 * 1024; 
const DEFAULT_WORKER_PORT = 38777;
const DEFAULT_WORKER_HOST = "127.0.0.1";

export function resolveOpenClawWorkerPort(options: {
  platform?: NodeJS.Platform; home?: string; env?: NodeJS.ProcessEnv; dataDir?: string; isolated?: boolean;
} = {}): number {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const env = options.env ?? process.env;
  const dataDir = options.dataDir ?? resolveMemIndexDataDir();
  let settings: Record<string, unknown> = {};
  try {
    const doc = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8").replace(/^\uFEFF/, ""));
    settings = doc?.env && typeof doc.env === "object" && !Array.isArray(doc.env)
      && Object.keys(doc.env).some(key => /^(MEMINDEX_|AGENT_MEM_)/.test(key)) ? doc.env : doc ?? {};
  } catch { }
  const names = ["MEMINDEX_WORKER_PORT", "AGENT_MEM_WORKER_PORT"];
  const configured = names.map(name => env[name]).find(Boolean) ?? names.map(name => settings[name]).find(Boolean);
  if (configured !== undefined) return parseInt(String(configured), 10);
  const usual = platform === "win32"
    ? 39000 + createHash("sha256").update(win32.resolve(home).toLowerCase()).digest().readUInt32BE(0) % 500
    : DEFAULT_WORKER_PORT;
  if (platform === "win32") {
    try {
      const state = JSON.parse(readFileSync(join(dataDir, "state", "worker-port.json"), "utf8").replace(/^\uFEFF/, ""));
      if (state?.defaultPort !== usual || !Number.isInteger(state.port) || state.port < 49000 || state.port > 65535) return usual;
      // Isolation matters only when there is a saved Windows fallback to adopt.
      const path = resolve(dataDir);
      const isolated = options.isolated ?? (Boolean(env.MEMINDEX_TEST_FORBIDDEN_DATA_DIR)
        || [tmpdir()].some(root => resolve(root) !== resolve(home)
          && (path === resolve(root) || path.startsWith(resolve(root) + sep))));
      if (!isolated) return state.port;
    } catch { }
  }
  return usual;
}

const EMOJI_POOL = [
  "🔧","📐","🔍","💻","🧪","🐛","🛡️","☁️","📦","🎯",
  "🔮","⚡","🌊","🎨","📊","🚀","🔬","🏗️","📝","🎭",
];

function poolEmojiForAgent(agentId: string): string {
  let hash = 0;
  for (let i = 0; i < agentId.length; i++) {
    hash = ((hash << 5) - hash + agentId.charCodeAt(i)) | 0;
  }
  return EMOJI_POOL[Math.abs(hash) % EMOJI_POOL.length];
}

const DEFAULT_PRIMARY_EMOJI = "🦞";
const DEFAULT_CLAUDE_CODE_EMOJI = "⌨️";
const DEFAULT_CLAUDE_CODE_LABEL = "Claude Code Session";
const DEFAULT_FALLBACK_EMOJI = "🦀";

function buildGetSourceLabel(
  emojiConfig: FeedEmojiConfig | undefined
): (project: string | null | undefined) => string {
  const primary = emojiConfig?.primary ?? DEFAULT_PRIMARY_EMOJI;
  const claudeCode = emojiConfig?.claudeCode ?? DEFAULT_CLAUDE_CODE_EMOJI;
  const claudeCodeLabel = emojiConfig?.claudeCodeLabel ?? DEFAULT_CLAUDE_CODE_LABEL;
  const fallback = emojiConfig?.default ?? DEFAULT_FALLBACK_EMOJI;
  const pinnedAgents = emojiConfig?.agents ?? {};

  return function getSourceLabel(project: string | null | undefined): string {
    if (!project) return fallback;
    if (project.startsWith("openclaw-")) {
      const agentId = project.slice("openclaw-".length);
      if (!agentId) return `${primary} openclaw`;
      const emoji = pinnedAgents[agentId] || poolEmojiForAgent(agentId);
      return `${emoji} ${agentId}`;
    }
    if (project === "openclaw") {
      return `${primary} openclaw`;
    }
    const trimmedLabel = claudeCodeLabel.trim();
    if (!trimmedLabel) {
      return `${claudeCode} ${project}`;
    }
    return `${claudeCode} ${trimmedLabel} (${project})`;
  };
}

let _workerHost = DEFAULT_WORKER_HOST;

function workerBaseUrl(port: number): string {
  const host = _workerHost.includes(":") && !_workerHost.startsWith("[")
    ? `[${_workerHost}]` : _workerHost;
  return `http://${host}:${port}`;
}

function resolveMemIndexDataDir(): string {
  const names = ["MEMINDEX_DATA_DIR", "AGENT_MEM_DATA_DIR"];
  const defaultDir = join(homedir(), ".memindex");
  let configured = names.map(name => process.env[name]).find(Boolean);
  if (!configured) {
    try {
      const doc = JSON.parse(readFileSync(join(defaultDir, "settings.json"), "utf8").replace(/^\uFEFF/, ""));
      const env = doc?.env;
      const nested = env !== null && typeof env === "object" && !Array.isArray(env)
        && Object.keys(env).some(key => /^(MEMINDEX_|AGENT_MEM_)/.test(key));
      const settings = nested ? env : doc;
      configured = names.map(name => settings?.[name]).find(value => typeof value === "string" && value);
    } catch { }
  }
  configured ||= defaultDir;
  const dataDir = configured === "~" ? homedir()
    : configured.startsWith("~/") || (process.platform === "win32" && configured.startsWith("~\\"))
      ? join(homedir(), configured.slice(2)) : configured;
  return dataDir;
}

function workerAuthHeaders(): Record<string, string> {
  const secret = readFileSync(join(resolveMemIndexDataDir(), "worker-secret"), "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error("Worker secret is invalid");
  return { "Content-Type": "application/json", "X-Memindex-Secret": secret };
}

// Reads send the secret when there is one. Without it the request still goes out and the
// worker answers plainly, so a missing file never trips the circuit breaker.
function workerReadHeaders(): Record<string, string> {
  try {
    return workerAuthHeaders();
  } catch {
    return {};
  }
}

const CIRCUIT_BREAKER_THRESHOLD = 3;
const CIRCUIT_BREAKER_COOLDOWN_MS = 30_000;

type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

let _circuitState: CircuitState = "CLOSED";
let _circuitFailures = 0;
let _circuitOpenedAt = 0;
let _halfOpenProbeInFlight = false;

function circuitAllow(logger: PluginLogger): boolean {
  if (_circuitState === "CLOSED") return true;
  if (_circuitState === "OPEN") {
    if (Date.now() - _circuitOpenedAt >= CIRCUIT_BREAKER_COOLDOWN_MS) {
      _circuitState = "HALF_OPEN";
      logger.info("[memindex] Circuit breaker: probing worker connection");
      if (_halfOpenProbeInFlight) return false;
      _halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }
  if (_halfOpenProbeInFlight) return false;
  _halfOpenProbeInFlight = true;
  return true;
}

function circuitOnSuccess(logger: PluginLogger): void {
  if (_circuitState !== "CLOSED") {
    logger.info("[memindex] Worker connection restored — circuit closed");
  }
  _circuitState = "CLOSED";
  _circuitFailures = 0;
  _halfOpenProbeInFlight = false;
}

function circuitOnFailure(logger: PluginLogger): void {
  _halfOpenProbeInFlight = false;
  _circuitFailures++;
  if (
    _circuitState === "HALF_OPEN" ||
    (_circuitState === "CLOSED" && _circuitFailures >= CIRCUIT_BREAKER_THRESHOLD)
  ) {
    _circuitState = "OPEN";
    _circuitOpenedAt = Date.now();
    logger.warn(
      `[memindex] Worker unreachable — disabling requests for ${CIRCUIT_BREAKER_COOLDOWN_MS / 1000}s`
    );
  }
}

function circuitReset(): void {
  _circuitState = "CLOSED";
  _circuitFailures = 0;
  _circuitOpenedAt = 0;
  _halfOpenProbeInFlight = false;
}

async function workerPost(
  port: number,
  path: string,
  body: Record<string, unknown>,
  logger: PluginLogger
): Promise<Record<string, unknown> | null> {
  if (!circuitAllow(logger)) return null;
  try {
    const response = await fetch(`${workerBaseUrl(port)}${path}`, {
      method: "POST",
      headers: workerAuthHeaders(),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      circuitOnFailure(logger);
      logger.warn(`[memindex] Worker POST ${path} returned ${response.status}`);
      return null;
    }
    circuitOnSuccess(logger);
    return (await response.json()) as Record<string, unknown>;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    circuitOnFailure(logger);
    if (_circuitState !== "OPEN") {
      logger.warn(`[memindex] Worker POST ${path} failed: ${message}`);
    }
    return null;
  }
}

function workerPostFireAndForget(
  port: number,
  path: string,
  body: Record<string, unknown>,
  logger: PluginLogger
): void {
  if (!circuitAllow(logger)) return;
  Promise.resolve().then(() => fetch(`${workerBaseUrl(port)}${path}`, {
    method: "POST",
    headers: workerAuthHeaders(),
    body: JSON.stringify(body),
  })).then((response) => {
    if (!response.ok) {
      circuitOnFailure(logger);
      logger.warn(`[memindex] Worker POST ${path} returned ${response.status}`);
      return;
    }
    circuitOnSuccess(logger);
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    circuitOnFailure(logger);
    if (_circuitState !== "OPEN") {
      logger.warn(`[memindex] Worker POST ${path} failed: ${message}`);
    }
  });
}

async function workerGetText(
  port: number,
  path: string,
  logger: PluginLogger
): Promise<string | null> {
  if (!circuitAllow(logger)) return null;
  try {
    const response = await fetch(`${workerBaseUrl(port)}${path}`, { headers: workerReadHeaders() });
    if (!response.ok) {
      circuitOnFailure(logger);
      logger.warn(`[memindex] Worker GET ${path} returned ${response.status}`);
      return null;
    }
    circuitOnSuccess(logger);
    return await response.text();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    circuitOnFailure(logger);
    if (_circuitState !== "OPEN") {
      logger.warn(`[memindex] Worker GET ${path} failed: ${message}`);
    }
    return null;
  }
}

async function workerGetJson(
  port: number,
  path: string,
  logger: PluginLogger
): Promise<Record<string, unknown> | null> {
  const text = await workerGetText(port, path, logger);
  if (!text) return null;

  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    logger.warn(`[memindex] Worker GET ${path} returned non-JSON response`);
    return null;
  }
}

/**
 * How captured observation text is escaped for one channel's Markdown. Only the
 * channels whose renderer honours a backslash escape get one: Telegram's legacy
 * `Markdown` parse mode escapes exactly _, *, backtick and [ (Bot API docs), and Discord
 * escapes its own markdown set. Every other channel renders backslashes as text,
 * so its message is left unchanged.
 */
type EscapeDynamicText = (value: string) => string;

const leaveTextUnchanged: EscapeDynamicText = (value) => value;

const ESCAPE_DYNAMIC_TEXT_BY_CHANNEL: Record<string, EscapeDynamicText> = {
  telegram: (value) => value.replace(/([_*`\[])/g, "\\$1"),
  discord: (value) =>
    value
      .replace(/([\\_*`~|>\[\]])/g, "\\$1")
      .replace(/^(-?)(#{1,3} )/gm, "\\$1$2"),
};

export function escapeDynamicTextForChannel(channel: string): EscapeDynamicText {
  return ESCAPE_DYNAMIC_TEXT_BY_CHANNEL[channel] ?? leaveTextUnchanged;
}

export function formatObservationMessage(
  observation: ObservationSSEPayload,
  getSourceLabel: (project: string | null | undefined) => string,
  escapeDynamicText: EscapeDynamicText = leaveTextUnchanged,
): string {
  const title = escapeDynamicText(observation.title || "Untitled");
  const source = escapeDynamicText(getSourceLabel(observation.project));
  const isDetailed = DETAILED_FEED_TYPES.has(observation.type);
  const parts = [`${source}\n**${title}**`];
  if (observation.subtitle) {
    parts.push(escapeDynamicText(truncateText(observation.subtitle, isDetailed ? 500 : 260)));
  }

  if (!isDetailed) {
    return truncateText(parts.join("\n"), COMPACT_FEED_MAX_CHARS);
  }

  if (observation.narrative) {
    parts.push(`Narrative\n${escapeDynamicText(truncateText(observation.narrative, 900))}`);
  }

  const facts = parseStringArray(observation.facts).slice(0, DETAILED_FACT_LIMIT);
  if (facts.length > 0) {
    parts.push(`Facts\n${facts.map((fact) => `- ${escapeDynamicText(truncateText(fact, 320))}`).join("\n")}`);
  }

  const concepts = parseStringArray(observation.concepts).slice(0, 8);
  if (concepts.length > 0) {
    parts.push(`Concepts: ${concepts.map(escapeDynamicText).join(", ")}`);
  }

  return truncateText(parts.join("\n\n"), DETAILED_FEED_MAX_CHARS);
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const hardLimit = Math.max(0, maxChars - 3);
  const truncated = value.slice(0, hardLimit);
  const lastWhitespace = truncated.search(/\s+\S*$/);
  const boundary = lastWhitespace > Math.floor(hardLimit * 0.65) ? lastWhitespace : hardLimit;
  return `${truncated.slice(0, boundary).trimEnd()}...`;
}

function parseStringArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

const CHANNEL_SEND_MAP: Record<string, { namespace: string; functionName: string }> = {
  telegram: { namespace: "telegram", functionName: "sendMessageTelegram" },
  whatsapp: { namespace: "whatsapp", functionName: "sendMessageWhatsApp" },
  discord: { namespace: "discord", functionName: "sendMessageDiscord" },
  slack: { namespace: "slack", functionName: "sendMessageSlack" },
  signal: { namespace: "signal", functionName: "sendMessageSignal" },
  imessage: { namespace: "imessage", functionName: "sendMessageIMessage" },
  line: { namespace: "line", functionName: "sendMessageLine" },
};

async function sendDirectTelegram(
  botToken: string,
  chatId: string,
  text: string,
  logger: PluginLogger
): Promise<void> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "Markdown",
      }),
    });
    if (!response.ok) {
      const body = await response.text();
      logger.warn(`[memindex] Direct Telegram send failed (${response.status}): ${body}`);
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`[memindex] Direct Telegram send error: ${message}`);
  }
}

function sendToChannel(
  api: OpenClawPluginApi,
  channel: string,
  to: string,
  text: string,
  botToken?: string
): Promise<void> {
  if (botToken && channel === "telegram") {
    return sendDirectTelegram(botToken, to, text, api.logger);
  }

  const mapping = CHANNEL_SEND_MAP[channel];
  if (!mapping) {
    api.logger.warn(`[memindex] Unsupported channel type: ${channel}`);
    return Promise.resolve();
  }

  const channelApi = api.runtime.channel[mapping.namespace];
  if (!channelApi) {
    api.logger.warn(`[memindex] Channel "${channel}" not available in runtime`);
    return Promise.resolve();
  }

  const senderFunction = channelApi[mapping.functionName];
  if (!senderFunction) {
    api.logger.warn(`[memindex] Channel "${channel}" has no ${mapping.functionName} function`);
    return Promise.resolve();
  }

  const args: unknown[] = channel === "whatsapp"
    ? [to, text, { verbose: false }]
    : [to, text];

  return senderFunction(...args).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    api.logger.error(`[memindex] Failed to send to ${channel}: ${message}`);
  });
}

async function connectToSSEStream(
  api: OpenClawPluginApi,
  resolvePort: () => number,
  channel: string,
  to: string,
  abortController: AbortController,
  setConnectionState: (state: ConnectionState) => void,
  getSourceLabel: (project: string | null | undefined) => string,
  botToken?: string
): Promise<void> {
  let backoffMs = 1000;
  const maxBackoffMs = 30000;
  const escapeDynamicText = escapeDynamicTextForChannel(channel);

  while (!abortController.signal.aborted) {
    try {
      setConnectionState("reconnecting");
      const port = resolvePort();
      api.logger.info(`[memindex] Connecting to SSE stream at ${workerBaseUrl(port)}/stream`);

      const response = await fetch(`${workerBaseUrl(port)}/stream`, {
        signal: abortController.signal,
        headers: { ...workerReadHeaders(), Accept: "text/event-stream" },
      });

      if (!response.ok) {
        throw new Error(`SSE stream returned HTTP ${response.status}`);
      }

      if (!response.body) {
        throw new Error("SSE stream response has no body");
      }

      setConnectionState("connected");
      backoffMs = 1000;
      api.logger.info("[memindex] Connected to SSE stream");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        if (buffer.length > MAX_SSE_BUFFER_SIZE) {
          api.logger.warn("[memindex] SSE buffer overflow, clearing buffer");
          buffer = "";
        }

        const frames = buffer.split("\n\n");
        buffer = frames.pop() || "";

        for (const frame of frames) {
          const dataLines = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim());
          if (dataLines.length === 0) continue;

          const jsonStr = dataLines.join("\n");
          if (!jsonStr) continue;

          try {
            const parsed = JSON.parse(jsonStr);
            if (parsed.type === "new_observation" && parsed.observation) {
              const event = parsed as SSENewObservationEvent;
              const message = formatObservationMessage(event.observation, getSourceLabel, escapeDynamicText);
              await sendToChannel(api, channel, to, message, botToken);
            }
          } catch (parseError: unknown) {
            const errorMessage = parseError instanceof Error ? parseError.message : String(parseError);
            api.logger.warn(`[memindex] Failed to parse SSE frame: ${errorMessage}`);
          }
        }
      }
    } catch (error: unknown) {
      if (abortController.signal.aborted) {
        break;
      }
      setConnectionState("reconnecting");
      const errorMessage = error instanceof Error ? error.message : String(error);
      api.logger.warn(`[memindex] SSE stream error: ${errorMessage}. Reconnecting in ${backoffMs / 1000}s`);
    }

    if (abortController.signal.aborted) break;

    await new Promise((resolve) => setTimeout(resolve, backoffMs));
    backoffMs = Math.min(backoffMs * 2, maxBackoffMs);
  }

  setConnectionState("disconnected");
}

export default function memIndexPlugin(api: OpenClawPluginApi): void {
  const userConfig = (api.pluginConfig || {}) as MemIndexPluginConfig;
  const workerPort = (): number => userConfig.workerPort || resolveOpenClawWorkerPort();
  _workerHost = userConfig.workerHost || DEFAULT_WORKER_HOST;
  const baseProjectName = userConfig.project || "openclaw";
  const getSourceLabel = buildGetSourceLabel(userConfig.observationFeed?.emojis);

  function getProjectName(ctx: EventContext): string {
    if (ctx.agentId) {
      return `openclaw-${ctx.agentId}`;
    }
    return baseProjectName;
  }

  const sessionIds = new Map<string, string>();
  const canonicalSessionKeys = new Map<string, string>();
  const sessionAliasesByCanonicalKey = new Map<string, Set<string>>();
  const recentPromptInits = new Map<string, number>();
  const syncMemoryFile = userConfig.syncMemoryFile !== false; 
  const syncMemoryFileExclude = new Set(userConfig.syncMemoryFileExclude || []);

  function getContentSessionId(sessionKey?: string): string {
    const key = sessionKey || "default";
    if (!sessionIds.has(key)) {
      sessionIds.set(key, `openclaw-${key}-${Date.now()}`);
    }
    return sessionIds.get(key)!;
  }

  function shouldInjectContext(ctx?: EventContext): boolean {
    if (!syncMemoryFile) return false;
    const agentId = ctx?.agentId;
    if (agentId && syncMemoryFileExclude.has(agentId)) return false;
    return true;
  }

  type SessionTrackingContext = {
    sessionKey?: string;
    workspaceDir?: string;
    channelId?: string;
    conversationId?: string;
  };

  function getSessionAliases(ctx: SessionTrackingContext): string[] {
    const aliases = new Set<string>();
    for (const rawKey of [ctx.sessionKey, ctx.conversationId, ctx.channelId]) {
      const key = typeof rawKey === "string" ? rawKey.trim() : "";
      if (key) aliases.add(key);
    }
    if (aliases.size === 0) aliases.add("default");
    return Array.from(aliases);
  }

  function rememberSessionContext(ctx: SessionTrackingContext): { canonicalKey: string; contentSessionId: string } {
    const aliases = getSessionAliases(ctx);
    let canonicalKey = aliases.find((alias) => canonicalSessionKeys.has(alias));
    canonicalKey = canonicalKey ? canonicalSessionKeys.get(canonicalKey)! : aliases[0];
    let aliasSet = sessionAliasesByCanonicalKey.get(canonicalKey);
    if (!aliasSet) {
      aliasSet = new Set([canonicalKey]);
      sessionAliasesByCanonicalKey.set(canonicalKey, aliasSet);
    }
    for (const alias of aliases) {
      aliasSet.add(alias);
      canonicalSessionKeys.set(alias, canonicalKey);
    }
    const contentSessionId = getContentSessionId(canonicalKey);
    for (const alias of aliasSet) {
      sessionIds.set(alias, contentSessionId);
    }
    return { canonicalKey, contentSessionId };
  }

  function shouldSkipDuplicatePromptInit(contentSessionId: string, project: string, prompt: string): boolean {
    const now = Date.now();
    for (const [key, timestamp] of recentPromptInits) {
      if (now - timestamp > 2000) recentPromptInits.delete(key);
    }
    const cacheKey = `${contentSessionId}::${project}::${prompt}`;
    const lastSeenAt = recentPromptInits.get(cacheKey);
    recentPromptInits.set(cacheKey, now);
    return typeof lastSeenAt === "number" && now - lastSeenAt <= 2000;
  }

  function clearSessionContext(ctx: SessionTrackingContext): void {
    const aliases = getSessionAliases(ctx);
    const canonicalKey = aliases
      .map((alias) => canonicalSessionKeys.get(alias))
      .find(Boolean) || aliases[0];
    const knownAliases = sessionAliasesByCanonicalKey.get(canonicalKey) || new Set([canonicalKey, ...aliases]);
    for (const alias of knownAliases) {
      canonicalSessionKeys.delete(alias);
      sessionIds.delete(alias);
    }
    sessionAliasesByCanonicalKey.delete(canonicalKey);
    sessionIds.delete(canonicalKey);
  }

  const CONTEXT_CACHE_TTL_MS = 60_000;
  const contextCache = new Map<string, { text: string; fetchedAt: number }>();

  async function getContextForPrompt(ctx?: EventContext): Promise<string | null> {
    const projects = [baseProjectName];
    const agentProject = ctx ? getProjectName(ctx) : null;
    if (agentProject && agentProject !== baseProjectName) {
      projects.push(agentProject);
    }
    const cacheKey = projects.join(",");

    const cached = contextCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < CONTEXT_CACHE_TTL_MS) {
      return cached.text;
    }

    const contextText = await workerGetText(
      workerPort(),
      `/api/context/inject?projects=${encodeURIComponent(cacheKey)}`,
      api.logger
    );
    if (contextText && contextText.trim().length > 0) {
      const trimmed = contextText.trim();
      contextCache.set(cacheKey, { text: trimmed, fetchedAt: Date.now() });
      return trimmed;
    }
    return null;
  }

  async function initSessionOnce(ctx: EventContext, promptText: string, via: string): Promise<void> {
    const { contentSessionId } = rememberSessionContext(ctx);
    const projectName = getProjectName(ctx);

    if (shouldSkipDuplicatePromptInit(contentSessionId, projectName, promptText)) {
      api.logger.info(`[memindex] Skipping duplicate prompt init: contentSessionId=${contentSessionId} project=${projectName} via=${via}`);
      return;
    }

    await workerPost(workerPort(), "/api/sessions/init", {
      contentSessionId,
      project: projectName,
      prompt: promptText,
    }, api.logger);

    api.logger.info(`[memindex] Session initialized via ${via}: contentSessionId=${contentSessionId} project=${projectName}`);
  }

  api.on("session_start", async (_event, ctx) => {
    await initSessionOnce(ctx, "session start", "session_start");
  });

  api.on("message_received", async (event, ctx) => {
    const { canonicalKey, contentSessionId } = rememberSessionContext(ctx);
    api.logger.info(`[memindex] Message received — prompt capture deferred to before_agent_start: session=${canonicalKey} contentSessionId=${contentSessionId} hasContent=${Boolean(event.content)}`);
  });

  // OpenClaw also compacts between two tool calls. An init here would store a
  // prompt nobody sent, and the rest of a wholly private turn would belong to it.
  api.on("after_compaction", async (_event, ctx) => {
    rememberSessionContext(ctx);
  });

  api.on("before_agent_start", async (event, ctx) => {
    await initSessionOnce(ctx, event.prompt || "agent run", "before_agent_start");
  });

  api.on("before_prompt_build", async (_event, ctx) => {
    if (!shouldInjectContext(ctx)) return;

    const contextText = await getContextForPrompt(ctx);
    if (contextText) {
      api.logger.info(`[memindex] Context injected via system prompt for agent=${ctx.agentId ?? "unknown"}`);
      return { appendSystemContext: contextText };
    }
  });

  api.on("after_tool_call", (event, ctx) => {
    api.logger.info(`[memindex] after_tool_call fired: tool=${event.toolName ?? "unknown"} agent=${ctx.agentId ?? "none"} session=${ctx.sessionKey ?? "none"}`);
    const toolName = event.toolName;
    if (!toolName) return;

    if (toolName.startsWith("memory_")) return;

    const { canonicalKey, contentSessionId } = rememberSessionContext(ctx);

    let toolResponseText = typeof event.result === "string" ? event.result : "";
    const content = event.result && typeof event.result === "object"
      ? (event.result as { content?: Array<{ type: string; text?: string }> }).content
      : undefined;
    if (Array.isArray(content)) {
      toolResponseText = content
        .filter((block) => (block.type === "tool_result" || block.type === "text") && "text" in block)
        .map((block) => String(block.text))
        .join("\n");
    }

    if (typeof event.error === "string" && event.error.length > 0) {
      toolResponseText = [`Error: ${event.error}`, toolResponseText].filter(Boolean).join("\n");
    }

    const MAX_TOOL_RESPONSE_LENGTH = 1000;
    if (toolResponseText.length > MAX_TOOL_RESPONSE_LENGTH) {
      toolResponseText = toolResponseText.slice(0, MAX_TOOL_RESPONSE_LENGTH);
    }

    const workspaceDir = ctx.workspaceDir || process.cwd();
    if (!ctx.workspaceDir) {
      api.logger.info(`[memindex] after_tool_call missing workspaceDir; using process.cwd(): session=${canonicalKey} tool=${toolName}`);
    }

    const params = event.params ?? {};
    const toolInput = toolName === "read" && typeof params.path === "string"
      && !(typeof params.file_path === "string" && params.file_path.length > 0)
      ? { ...params, file_path: params.path }
      : params;
    workerPostFireAndForget(workerPort(), "/api/sessions/observations", {
      contentSessionId,
      tool_name: CAPTURE_TOOL_NAMES.get(toolName) ?? toolName,
      tool_input: toolInput,
      tool_response: toolResponseText,
      cwd: workspaceDir,
    }, api.logger);
  });

  api.on("agent_end", async (event, ctx) => {
    const { contentSessionId } = rememberSessionContext(ctx);

    let lastAssistantMessage = "";
    if (Array.isArray(event.messages)) {
      for (let i = event.messages.length - 1; i >= 0; i--) {
        const message = event.messages[i];
        if (message?.role === "assistant") {
          if (typeof message.content === "string") {
            lastAssistantMessage = message.content;
          } else if (Array.isArray(message.content)) {
            lastAssistantMessage = message.content
              .filter((block) => block.type === "text")
              .map((block) => block.text || "")
              .join("\n");
          }
          break;
        }
      }
    }

    await workerPost(workerPort(), "/api/sessions/summarize", {
      contentSessionId,
      last_assistant_message: lastAssistantMessage,
      // Without a time a private turn's reply is filed under the last public prompt.
      enqueuedAtEpochMs: Date.now(),
    }, api.logger);
  });

  api.on("session_end", async (_event, ctx) => {
    clearSessionContext(ctx);
    api.logger.info(`[memindex] Session tracking cleaned up`);
  });

  api.on("gateway_start", async () => {
    circuitReset();
    sessionIds.clear();
    contextCache.clear();
    recentPromptInits.clear();
    canonicalSessionKeys.clear();
    sessionAliasesByCanonicalKey.clear();
    api.logger.info("[memindex] Gateway started — session tracking reset");
  });

  let sseAbortController: AbortController | null = null;
  let connectionState: ConnectionState = "disconnected";
  let connectionPromise: Promise<void> | null = null;

  api.registerService({
    id: "memindex-observation-feed",
    start: async (_ctx) => {
      if (sseAbortController) {
        sseAbortController.abort();
        if (connectionPromise) {
          await connectionPromise;
          connectionPromise = null;
        }
      }

      const feedConfig = userConfig.observationFeed;

      if (!feedConfig?.enabled) {
        api.logger.info("[memindex] Observation feed disabled");
        return;
      }

      if (!feedConfig.channel || !feedConfig.to) {
        api.logger.warn("[memindex] Observation feed misconfigured — channel or target missing");
        return;
      }

      api.logger.info(`[memindex] Observation feed starting — channel: ${feedConfig.channel}, target: ${feedConfig.to}`);

      sseAbortController = new AbortController();
      connectionPromise = connectToSSEStream(
        api,
        workerPort,
        feedConfig.channel,
        feedConfig.to,
        sseAbortController,
        (state) => { connectionState = state; },
        getSourceLabel,
        feedConfig.botToken
      );
    },
    stop: async (_ctx) => {
      if (sseAbortController) {
        sseAbortController.abort();
        sseAbortController = null;
      }
      if (connectionPromise) {
        await connectionPromise;
        connectionPromise = null;
      }
      connectionState = "disconnected";
      api.logger.info("[memindex] Observation feed stopped — SSE connection closed");
    },
  });

  function workerResultText(data: Record<string, unknown>): string {
    const content = Array.isArray(data.content) ? data.content : [];
    const text = content
      .filter((block): block is { type: "text"; text: string } => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("\n")
      .trim();
    return text || "No results found.";
  }

  function parseLimit(arg: string | undefined, fallback = 10): number {
    const parsed = Number(arg);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(1, Math.min(50, Math.trunc(parsed)));
  }

  api.registerCommand({
    name: "memindex_feed",
    description: "Show or toggle MemIndex observation feed status",
    acceptsArgs: true,
    handler: async (ctx) => {
      const feedConfig = userConfig.observationFeed;

      if (!feedConfig) {
        return { text: "Observation feed not configured. Add observationFeed to your plugin config." };
      }

      const arg = ctx.args?.trim();

      if (arg === "on") {
        api.logger.info("[memindex] Feed enable requested via command");
        return { text: "Feed enable requested. Update observationFeed.enabled in your plugin config to persist." };
      }

      if (arg === "off") {
        api.logger.info("[memindex] Feed disable requested via command");
        return { text: "Feed disable requested. Update observationFeed.enabled in your plugin config to persist." };
      }

      return { text: [
        "MemIndex Observation Feed",
        `Enabled: ${feedConfig.enabled ? "yes" : "no"}`,
        `Channel: ${feedConfig.channel || "not set"}`,
        `Target: ${feedConfig.to || "not set"}`,
        `Connection: ${connectionState}`,
      ].join("\n") };
    },
  });

  api.registerCommand({
    name: "memindex-search",
    description: "Search MemIndex observations by query",
    acceptsArgs: true,
    handler: async (ctx) => {
      const raw = ctx.args?.trim() || "";
      if (!raw) {
        return "Usage: /memindex-search <query> [limit]";
      }

      const pieces = raw.split(/\s+/);
      const maybeLimit = pieces[pieces.length - 1];
      const hasTrailingLimit = /^\d+$/.test(maybeLimit);
      const limit = hasTrailingLimit ? parseLimit(maybeLimit, 10) : 10;
      const query = hasTrailingLimit ? pieces.slice(0, -1).join(" ") : raw;

      const data = await workerGetJson(
        workerPort(),
        `/api/search/observations?query=${encodeURIComponent(query)}&limit=${limit}`,
        api.logger,
      );

      if (!data) {
        return "MemIndex search failed (worker unavailable or invalid response).";
      }

      return [
        `MemIndex Search: \"${query}\"`,
        workerResultText(data),
      ].join("\n");
    },
  });

  api.registerCommand({
    name: "memindex-recent",
    description: "Show recent MemIndex context for a project",
    acceptsArgs: true,
    handler: async (ctx) => {
      const raw = ctx.args?.trim() || "";
      const parts = raw ? raw.split(/\s+/) : [];
      const maybeLimit = parts.length > 0 ? parts[parts.length - 1] : "";
      const hasTrailingLimit = /^\d+$/.test(maybeLimit);
      const limit = hasTrailingLimit ? parseLimit(maybeLimit, 3) : 3;
      const project = hasTrailingLimit ? parts.slice(0, -1).join(" ") : raw;

      const params = new URLSearchParams();
      params.set("limit", String(limit));
      if (project) params.set("project", project);

      const data = await workerGetJson(
        workerPort(),
        `/api/context/recent?${params.toString()}`,
        api.logger,
      );

      if (!data) {
        return "MemIndex recent context failed (worker unavailable or invalid response).";
      }

      return [
        "MemIndex Recent Context",
        `Project: ${project || "(auto)"}`,
        workerResultText(data),
      ].join("\n");
    },
  });

  api.registerCommand({
    name: "memindex-timeline",
    description: "Find best memory match and show nearby timeline events",
    acceptsArgs: true,
    handler: async (ctx) => {
      const raw = ctx.args?.trim() || "";
      if (!raw) {
        return "Usage: /memindex-timeline <query> [depthBefore] [depthAfter]";
      }

      const parts = raw.split(/\s+/);
      let depthAfter = 5;
      let depthBefore = 5;

      if (parts.length >= 2 && /^\d+$/.test(parts[parts.length - 1])) {
        depthAfter = parseLimit(parts.pop(), 5);
      }
      if (parts.length >= 2 && /^\d+$/.test(parts[parts.length - 1])) {
        depthBefore = parseLimit(parts.pop(), 5);
      }

      const query = parts.join(" ");
      const params = new URLSearchParams({
        query,
        mode: "auto",
        depth_before: String(depthBefore),
        depth_after: String(depthAfter),
      });

      const data = await workerGetJson(
        workerPort(),
        `/api/timeline/by-query?${params.toString()}`,
        api.logger,
      );

      if (!data) {
        return "MemIndex timeline lookup failed (worker unavailable or invalid response).";
      }

      return [
        `MemIndex Timeline: \"${query}\"`,
        workerResultText(data),
      ].join("\n");
    },
  });

  api.registerCommand({
    name: "memindex_status",
    description: "Check MemIndex worker health and session status",
    handler: async () => {
      const port = workerPort();
      const healthText = await workerGetText(port, "/api/health", api.logger);
      if (!healthText) {
        return { text: `MemIndex worker unreachable at port ${port}` };
      }

      try {
        const health = JSON.parse(healthText);
        return { text: [
          "MemIndex Worker Status",
          `Status: ${health.status || "unknown"}`,
          `Port: ${port}`,
          `Active sessions: ${sessionIds.size}`,
          `Observation feed: ${connectionState}`,
        ].join("\n") };
      } catch {
        return { text: `MemIndex worker responded but returned unexpected data` };
      }
    },
  });

  api.logger.info(`[memindex] OpenClaw plugin loaded — v1.0.0 (worker: ${_workerHost}:${workerPort()})`);
}
