import { join } from "node:path";
import { canonicalCaptureToolName } from "../../shared/capture-tool-names.js";
import { SettingsDefaultsManager } from "../../shared/SettingsDefaultsManager.js";
import { parseSearchResponse } from "./contract.js";
import { MEMORY_SEARCH_CALLER_TIMEOUT_MS } from "../../services/sync/chroma-search-budget.js";
import { normalizePlatformSource } from "../../shared/platform-source.js";
import { isConnectionRefusedError } from "../../shared/connection-errors.js";
import { formatHostForUrl } from "../../shared/worker-url.js";
import { stripMemoryTags } from "../../utils/tag-stripping.js";
import { retryWhileRefused } from "./worker-retry.js";
import { verifiedWorkerAuth, WorkerIdentityError } from "../../shared/worker-auth.js";

export interface OpenCodeClient {
  session?: {
    messages?(options: {
      path: { id: string };
      query?: { directory?: string };
    }): Promise<{ data?: OpenCodeMessageSnapshot[] }>;
  };
}

export interface OpenCodeMessageSnapshot {
  info?: {
    role?: string;
    summary?: boolean;
    time?: { completed?: number };
  };
  parts?: Array<{ type: string; text?: string; ignored?: boolean }>;
}

export interface CoreContext {
  directory: string;
  client?: OpenCodeClient;
}

function resolveWorkerBaseUrl(readOnly = false): string {
  const settingsPath = join(
    SettingsDefaultsManager.get("MEMINDEX_DATA_DIR"),
    "settings.json",
  );
  const settings = readOnly
    ? SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true })
    : SettingsDefaultsManager.loadFromFile(settingsPath);
  return `http://${formatHostForUrl(settings.MEMINDEX_WORKER_HOST)}:${settings.MEMINDEX_WORKER_PORT}`;
}

const WORKER_BASE_URL = resolveWorkerBaseUrl();
function currentWorkerBaseUrl(): string {
  return process.platform === 'win32' ? resolveWorkerBaseUrl(true) : WORKER_BASE_URL;
}
const MAX_TOOL_RESPONSE_LENGTH = 1000;

// SessionStart context is source-scoped by default: the worker filters
// observations to the platform that recorded them, so a session started by one
// harness only sees that harness's memory. The Claude Code hook path honors
// MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES to opt out of that (#4251).
// The OpenCode plugin must honor the same switch, or a user who moves between
// harnesses sees their earlier memories disappear, and the setting silently
// does nothing for OpenCode.
//
// Read per request: this decides which memories a session can see, and the file is the
// user's own switch. A settings change should not need an OpenCode restart.
function includeAllSources(): boolean {
  const settingsPath = join(
    SettingsDefaultsManager.get("MEMINDEX_DATA_DIR"),
    "settings.json",
  );
  // readOnly: the plugin only reads the switch. loadFromFile would otherwise
  // rewrite the settings file to migrate defaults, and the plugin must not
  // mutate user settings as a side effect of rendering context.
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true });
  return settings.MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES === "true";
}

const PLATFORM_SOURCE = "opencode";

const JSON_HEADERS: Record<string, string> = { "Content-Type": "application/json" };

const WORKER_REQUEST_TIMEOUT_MS = 5_000;
// An explicit observation search must allow the full Chroma read budget plus
// time for the worker's keyword fallback, like the MCP search tool. Like the
// viewer, this caller cannot read worker settings: it assumes the default
// budget and waits 30 s, so a configured budget must stay at or below 25 s.
const WORKER_SEARCH_TIMEOUT_MS = MEMORY_SEARCH_CALLER_TIMEOUT_MS;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const UNVERIFIED_WARNING_INTERVAL_MS = 60_000;
let lastUnverifiedWarningAt = 0;

function warnUnverified(error: WorkerIdentityError): void {
  if (Date.now() - lastUnverifiedWarningAt < UNVERIFIED_WARNING_INTERVAL_MS) return;
  lastUnverifiedWarningAt = Date.now();
  console.warn(`[memindex] ${error.message}`);
}

// Returns true when the write should be tried again: the worker is not up yet, or the listener
// could not prove it is ours (often an older worker still running just after an update).
async function postToWorker(fetchImpl: typeof fetch, path: string, payload: string): Promise<boolean> {
  try {
    const url = `${currentWorkerBaseUrl()}${path}`;
    const init = await verifiedWorkerAuth(url, {
      method: "POST",
      keepalive: false, // Bun before 1.4 can resend a POST when a reused socket closes before the reply.
      headers: JSON_HEADERS,
      body: payload,
    }, { fetchImpl, timeoutMs: WORKER_REQUEST_TIMEOUT_MS });
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(WORKER_REQUEST_TIMEOUT_MS) });
    if (!response.ok) {
      console.warn(`[memindex] Worker POST ${path} returned ${response.status}`);
    }
    await response.body?.cancel();
    return false;
  } catch (error: unknown) {
    if (isConnectionRefusedError(error)) return true;
    if (error instanceof WorkerIdentityError) {
      warnUnverified(error);
      return true;
    }
    console.warn(`[memindex] Worker POST ${path} failed: ${errorMessage(error)}`);
    return false;
  }
}

async function workerPost(path: string, body: Record<string, unknown>): Promise<void> {
  const payload = JSON.stringify({
    ...body,
    platformSource: normalizePlatformSource(PLATFORM_SOURCE),
  });
  const fetchImpl = fetch;
  if (await postToWorker(fetchImpl, path, payload)) {
    void retryWhileRefused(() => postToWorker(fetchImpl, path, payload));
  }
}

async function workerGetText(path: string, timeoutMs = WORKER_REQUEST_TIMEOUT_MS): Promise<string | null> {
  try {
    const url = `${currentWorkerBaseUrl()}${path}`;
    const init = await verifiedWorkerAuth(url, { headers: JSON_HEADERS }, { timeoutMs: WORKER_REQUEST_TIMEOUT_MS });
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      console.warn(`[memindex] Worker GET ${path} returned ${response.status}`);
      await response.body?.cancel();
      return null;
    }
    return await response.text();
  } catch (error: unknown) {
    if (!isConnectionRefusedError(error)) {
      console.warn(`[memindex] Worker GET ${path} failed: ${errorMessage(error)}`);
    }
    return null;
  }
}

const MAX_SESSION_MAP_ENTRIES = 1000;

interface CachedMemoryContext {
  request: Promise<string | null>;
  failedAt?: number;
}
const contextByOpenCodeSessionId = new Map<string, CachedMemoryContext>();

const FAILED_CONTEXT_RETRY_MS = 60_000;

// The host's native ID remains stable across restarts and cache eviction.
function resolveContentSessionId(openCodeSessionId: string): string {
  return openCodeSessionId;
}

async function initializeSessionForUserPrompt(
  openCodeSessionId: string,
  cwd: string,
  prompt: string,
): Promise<void> {
  const contentSessionId = resolveContentSessionId(openCodeSessionId);
  await workerPost("/api/sessions/init", {
    contentSessionId,
    prompt,
    cwd,
    platform_source: PLATFORM_SOURCE,
    // A retry can arrive after the turn ended; the prompt still came first.
    eventOccurredAtEpochMs: Date.now(),
  });
}

function truncate(text: string): string {
  // Strip tagged private sections before the length cap, not after: a cut
  // through a block would drop its closing tag and the worker-side stripper
  // then keeps the (now unbalanced) remainder verbatim.
  const stripped = stripMemoryTags(text);
  return stripped.length > MAX_TOOL_RESPONSE_LENGTH
    ? stripped.slice(0, MAX_TOOL_RESPONSE_LENGTH)
    : stripped;
}

async function latestAssistantText(
  client: unknown,
  openCodeSessionId: string,
  directory: string,
  endedAtEpochMs: number,
): Promise<string> {
  const session = (client as OpenCodeClient | undefined)?.session;
  if (typeof session?.messages !== "function") return "";
  try {
    const { data } = await session.messages({ path: { id: openCodeSessionId }, query: { directory } });
    let latest: { completed: number; text: string } | null = null;
    for (const message of data ?? []) {
      const completed = message.info?.time?.completed;
      if (message.info?.role !== "assistant" || message.info.summary === true || typeof completed !== "number") continue;
      if (completed > endedAtEpochMs) continue; // the next turn's reply
      const text = (message.parts ?? [])
        .filter((part) => part.type === "text" && part.ignored !== true && typeof part.text === "string")
        .map((part) => part.text as string)
        .join("\n")
        .trim();
      if (text && (!latest || completed >= latest.completed)) latest = { completed, text };
    }
    return latest?.text ?? "";
  } catch (error: unknown) {
    console.warn(`[memindex] OpenCode message list failed for ${openCodeSessionId}: ${errorMessage(error)}`);
    return "";
  }
}

export interface MemIndexCore {
  captureTool(input: {
    tool: string;
    nativeToolName?: string;
    toolUseId?: string;
    sessionID: string;
    args?: Record<string, unknown>;
    output: string;
    failed?: boolean;
  }): Promise<void>;
  captureUserPrompt(sessionID: string, promptText: string): Promise<void>;
  captureAssistantMessage(sessionID: string, messageText: string): Promise<void>;
  captureSummary(sessionID: string, options?: { lastAssistantMessage?: string }): Promise<void>;
  forgetMemoryContext(sessionID: string): void;
  forgetSession(sessionID: string): void;
  memoryContext(sessionID: string): Promise<string | null>;
  search(query: string): Promise<string>;
}

export function createCore(ctx: CoreContext): MemIndexCore {
  const contextKeyFor = (sessionID: string, allSources: boolean): string => JSON.stringify([ctx.directory, sessionID, allSources]);

  function forgetMemoryContext(sessionID: string): void {
    for (const allSources of [false, true]) {
      contextByOpenCodeSessionId.delete(contextKeyFor(sessionID, allSources));
    }
  }

  function memoryContextFor(openCodeSessionId: string, cwd: string): Promise<string | null> {
    const allSources = includeAllSources();
    const key = contextKeyFor(openCodeSessionId, allSources);
    const cached = contextByOpenCodeSessionId.get(key);
    if (cached && (cached.failedAt === undefined || Date.now() - cached.failedAt < FAILED_CONTEXT_RETRY_MS)) {
      return cached.request;
    }
    contextByOpenCodeSessionId.delete(key);

    while (contextByOpenCodeSessionId.size >= MAX_SESSION_MAP_ENTRIES) {
      const oldestKey = contextByOpenCodeSessionId.keys().next().value;
      if (oldestKey === undefined) break;
      contextByOpenCodeSessionId.delete(oldestKey);
    }
    const platformSourceParam = allSources ? "" : `&platformSource=${PLATFORM_SOURCE}`;
    const entry: CachedMemoryContext = {
      request: workerGetText(
        `/api/context/inject?cwd=${encodeURIComponent(cwd)}${platformSourceParam}`,
      ),
    };
    contextByOpenCodeSessionId.set(key, entry);
    void entry.request.then((context) => {
      if (!context) entry.failedAt = Date.now();
    });
    return entry.request;
  }

  async function captureSummary(
    sessionID: string,
    options: { lastAssistantMessage?: string } = {},
  ): Promise<void> {
    // Taken before the reply is read back, which the next prompt can overtake.
    // Without a time a private turn's reply is filed under the last public prompt.
    const turnEndedAtEpochMs = Date.now();
    const contentSessionId = resolveContentSessionId(sessionID);
    await workerPost("/api/sessions/summarize", {
      contentSessionId,
      last_assistant_message:
        options.lastAssistantMessage ?? await latestAssistantText(ctx.client, sessionID, ctx.directory, turnEndedAtEpochMs),
      cwd: ctx.directory,
      platform_source: PLATFORM_SOURCE,
      enqueuedAtEpochMs: turnEndedAtEpochMs,
    });
  }

  return {
    async captureTool({ tool, nativeToolName, toolUseId, sessionID, args, output, failed }) {
      const contentSessionId = resolveContentSessionId(sessionID);
      let toolInput: Record<string, unknown> = args || {};
      if (tool === "apply_patch" && typeof toolInput.patchText === "string") {
        const { patchText, ...otherArgs } = toolInput;
        toolInput = { ...otherArgs, patch: patchText };
      }
      await workerPost("/api/sessions/observations", {
        contentSessionId,
        tool_name: canonicalCaptureToolName(tool),
        ...(toolUseId ? { tool_use_id: toolUseId } : {}),
        ...(nativeToolName ? { native_tool_name: nativeToolName } : {}),
        tool_input: toolInput,
        tool_response: failed ? { is_error: true, error: truncate(output || "") } : truncate(output || ""),
        cwd: ctx.directory,
        platform_source: PLATFORM_SOURCE,
      });
    },

    async captureUserPrompt(sessionID, promptText) {
      await initializeSessionForUserPrompt(sessionID, ctx.directory, promptText);
    },

    async captureAssistantMessage(sessionID, messageText) {
      const contentSessionId = resolveContentSessionId(sessionID);
      if (!messageText) return;
      await workerPost("/api/sessions/observations", {
        contentSessionId,
        tool_name: "assistant_message",
        tool_input: {},
        tool_response: truncate(messageText),
        cwd: ctx.directory,
        platform_source: PLATFORM_SOURCE,
      });
    },

    captureSummary,

    forgetMemoryContext,

    forgetSession: forgetMemoryContext,

    memoryContext(sessionID) {
      return memoryContextFor(sessionID, ctx.directory);
    },

    async search(query) {
      if (!query) return "Please provide a search query.";
      const text = await workerGetText(
        `/api/search/observations?query=${encodeURIComponent(query)}&limit=10`,
        WORKER_SEARCH_TIMEOUT_MS,
      );
      if (!text) {
        return "Memory search did not complete. Check the worker with: npx memindex status";
      }
      return parseSearchResponse(text, query);
    },
  };
}
