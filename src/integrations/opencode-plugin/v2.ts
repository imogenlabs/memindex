import { isMemIndexTool, WORK_STATE_WRITE_TOOL } from "../../shared/work-state-tool.js";
import { CONTEXT_TAG_CLOSE, CONTEXT_TAG_OPEN } from "../../utils/context-injection.js";
import {
  codePointHead,
  guidanceForPaths,
  hintForPath,
  MAX_ENRICHMENT_CHARS,
  renderKeyList,
} from "./tool-call-guidance.js";
import { createCore, type MemIndexCore, type CoreContext } from "./core.js";
import { parseValidationIssues, type ValidationIssue } from "../tool-call-issues.js";
import { REAL_OPENCODE_V2_EVENT_TYPES } from "./contract.js";
import {
  appendResultNote,
  createDroppedArgumentsTracker,
  type DroppedArgumentsTracker,
} from "./dropped-arguments.js";

export const MEMINDEX_PLUGIN_ID = "memindex";

export interface V2Registration {
  dispose(): Promise<void>;
}

export interface V2ToolExecuteAfterEvent {
  /** Correlates the call with the raw `session.tool.called` bus event. */
  id?: string;
  /** Code Mode nested calls have no bus row and are deliberately not matched. */
  codemode?: boolean;
  status?: string;
  tool?: string;
  sessionID?: string;
  info?: { name?: string; input?: unknown };
  input?: Record<string, unknown>;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string } | string;
}

/** The V2 `execute.before` envelope, before the host validates the tool input. */
export interface V2ToolExecuteBeforeEvent {
  tool: string;
  sessionID: string;
  agent: string;
  info?: { name?: string; description?: string; input?: unknown };
  input: Record<string, unknown>;
}

export interface V2PromptEvent {
  sessionID: string;
  prompt: { text?: string };
}

export interface V2ContextEvent {
  sessionID: string;
  system: Array<{ type: string; text?: string }>;
}

export interface V2CompactionEvent {
  sessionID: string;
  messages?: unknown;
}

export interface V2BusEvent {
  type?: string;
  data?: {
    sessionID?: string;
    text?: string;
    /** `session.tool.called`: the call id and the raw model input. */
    id?: string;
    input?: Record<string, unknown>;
  };
  location?: { directory?: string } | null;
}

export interface SetupV2Options {
  resubscribeDelayMs?: number;
}

const RESUBSCRIBE_DELAY_MS = 10_000;

const MAX_TRACKED_SESSIONS = 1000;

// Abuse bound: the host's "Arguments provided" block is JSON-parsed only for
// its top-level key names, so a block past this size is not parsed at all.
const MAX_PROVIDED_ARGUMENTS_CHARS = 8 * 1024;

export interface OpenCodePluginContextV2 extends CoreContext {
  location?: { directory?: string; workspaceID?: string };
  tool?: {
    hook?: {
      (
        name: "execute.before",
        callback: (event: V2ToolExecuteBeforeEvent) => Promise<void> | void,
      ): Promise<V2Registration>;
      (
        name: "execute.after",
        callback: (event: V2ToolExecuteAfterEvent) => Promise<void> | void,
      ): Promise<V2Registration>;
    };
    transform?: (
      callback: (editor: {
        add(tool: {
          name: string;
          description: string;
          input: Record<string, unknown>;
          execute: (input: Record<string, unknown>) => Promise<{ content: string }>;
        }): void;
      }) => void,
    ) => Promise<V2Registration>;
  };
  session?: {
    hook?: <E>(
      name: string,
      callback: (event: E) => Promise<void> | void,
    ) => Promise<V2Registration>;
    context?: (input: { sessionID: string }) => Promise<readonly unknown[]>;
  };
  event?: {
    subscribe?: (options?: {
      signal?: AbortSignal;
      types?: readonly string[];
    }) => AsyncIterable<V2BusEvent>;
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : String(error);
}

function removeMemoryParts(system: Array<{ type: string; text?: string }>): void {
  for (let index = system.length - 1; index >= 0; index--) {
    const part = system[index];
    if (part?.type === "text" && part.text?.startsWith(CONTEXT_TAG_OPEN)) system.splice(index, 1);
  }
}

function waitUnlessAborted(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    (timer as { unref?: () => void }).unref?.();
    signal.addEventListener("abort", done, { once: true });
  });
}

const TRACKED_CALL_WAIT_MS = 50;
const TRACKED_CALL_POLL_MS = 1;

async function waitForTrackedCall(
  tracker: DroppedArgumentsTracker,
  id: string,
  timeoutMs = TRACKED_CALL_WAIT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!tracker.has(id) && Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(TRACKED_CALL_POLL_MS, timeoutMs));
      (timer as { unref?: () => void }).unref?.();
    });
  }
}

function declaredKeys(schema: unknown): Set<string> | undefined {
  if (!schema || (typeof schema !== "object" && typeof schema !== "function")) return undefined;
  const ast = (schema as { ast?: { _tag?: unknown; propertySignatures?: unknown } }).ast;
  if (ast && typeof ast === "object" && ast._tag === "Objects" && Array.isArray(ast.propertySignatures)) {
    const names = ast.propertySignatures
      .map((sig: unknown) => (sig && typeof sig === "object" ? (sig as { name?: unknown }).name : undefined))
      .filter((name): name is string => typeof name === "string");
    return new Set(names);
  }
  if (Array.isArray(schema)) return undefined;
  const record = schema as Record<string, unknown>;
  if ("$ref" in record || "anyOf" in record || "oneOf" in record || "allOf" in record) return undefined;
  const properties = record.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return undefined;
  return new Set(Object.keys(properties));
}

async function consumeBus(
  subscribe: (options: {
    signal: AbortSignal;
    types?: readonly string[];
  }) => AsyncIterable<V2BusEvent>,
  onEvent: (event: V2BusEvent) => void,
  signal: AbortSignal,
  resubscribeDelayMs: number,
): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of subscribe({
        signal,
        types: REAL_OPENCODE_V2_EVENT_TYPES,
      })) {
        if (signal.aborted) break;
        onEvent(event);
      }
    } catch (error: unknown) {
      if (!signal.aborted) {
        console.warn(`[memindex] OpenCode event stream failed: ${errorMessage(error)}`);
      }
    }
    if (!signal.aborted) await waitUnlessAborted(resubscribeDelayMs, signal);
  }
}

/**
 * Names the root-level `required` keys a tool call did not supply, so the
 * `execute.before` trace can log key names without ever logging input values.
 * Only a literal top-level array is trusted: `$ref`/`anyOf` and nested schemas
 * are deliberately not resolved, because guessing a key name would produce a
 * false warning about a call that may still be valid.
 */
export function missingRequiredKeys(schema: unknown, input: Record<string, unknown>): string[] {
  if (!schema || typeof schema !== "object") return [];
  const required = (schema as { required?: unknown }).required;
  if (!Array.isArray(required)) return [];
  // An own key carrying `undefined` is not a supplied value: a client that
  // serializes `{ fields: undefined }` drops the key entirely on the wire.
  return required.filter(
    (key): key is string =>
      typeof key === "string"
      && (!Object.prototype.hasOwnProperty.call(input, key) || input[key] === undefined),
  );
}

/**
 * Enriches the error the model sees in the same turn, after `core.captureTool`
 * has stored the host's original message. Literal schema guidance and
 * undeclared argument names are appended to the existing message under one
 * bound. The error object and every other event field keep their identity; no
 * input is repaired or replayed and no argument value is logged.
 */
export function enrichValidationError(
  event: V2ToolExecuteAfterEvent,
  droppedKeys: string[] = [],
): boolean {
  if (event.status !== "error") return false;
  const error = event.error;
  if (!error || typeof error !== "object" || typeof error.message !== "string") return false;
  const original = error.message;
  // A policy refusal is the host's decision: it must not be rewritten.
  if (!original || original.includes("<private>")) return false;

  const schema = event.info?.input;
  const tool = event.info?.name ?? event.tool;
  const issues = parseValidationIssues(original);
  const details = issues.filter((issue) => issue.path !== "");
  const counter = issues.find((issue) => issue.path === "")?.message;
  // Root missing keys outrank root value errors, which outrank nested paths.
  const rank = (issue: ValidationIssue): number =>
    /[.[\]]/.test(issue.path) ? 2 : /missing key/i.test(issue.message) ? 0 : 1;
  const ranked = [...details].sort((left, right) => rank(left) - rank(right));
  const kept = ranked.slice(0, 3);

  const lines: string[] = [];
  // Guidance comes from literal schema fields only. The primary key is the
  // first kept issue. It goes first: the single truncation bound must never
  // cut the most actionable instruction after a long list of issues.
  const primary = kept[0]?.path;
  if (tool && primary) {
    const [entry] = guidanceForPaths(schema, [primary]);
    if (entry?.type) {
      lines.push(`Reissue ${tool} with ${entry.key}: ${entry.type}${entry.description ? ` — ${entry.description}` : ""}`);
    }
  }

  const dropped = new Set(droppedKeys);
  if (issues.length > 0 && dropped.size > 0) {
    const ignored = renderKeyList(dropped);
    if (ignored) lines.push(`ignored: ${ignored}`);
  }

  for (const issue of kept) {
    const hint = hintForPath(schema, issue.path);
    lines.push(`- ${issue.path}: ${issue.message}${hint ? ` (${hint})` : ""}`);
  }
  if (counter) lines.push(`- ${counter}`);

  // Only the diagnostic JSON block is read, bounded and under try/catch. Its
  // top-level keys are names; a value never enters the enrichment.
  const header = "Arguments provided:\n";
  const start = original.indexOf(header);
  if (start >= 0) {
    const rest = original.slice(start + header.length);
    const block = rest.length <= MAX_PROVIDED_ARGUMENTS_CHARS ? rest.split(/\n\s*\n/, 1)[0] : "";
    if (block) {
      try {
        const provided: unknown = JSON.parse(block);
        if (provided && typeof provided === "object" && !Array.isArray(provided)) {
          const properties = (schema as { properties?: unknown } | null)?.properties;
          if (properties && typeof properties === "object" && !Array.isArray(properties)) {
            const undeclared = Object.keys(provided).filter(
              (key) => !Object.prototype.hasOwnProperty.call(properties, key) && !dropped.has(key),
            );
            const names = renderKeyList(undeclared);
            if (names) lines.push(`undeclared: ${names}`);
          }
        }
      } catch {
        // A malformed diagnostic block is not a contract to parse.
      }
    }
  }

  if (lines.length === 0) return false;
  // One emission bound; the host's prefix stays untouched and ours goes last.
  const addition = codePointHead(`\n${lines.join("\n")}`, MAX_ENRICHMENT_CHARS);
  try {
    error.message = original + addition;
    return true;
  } catch {
    // A frozen or accessor-backed host error must not throw out of the hook.
    return false;
  }
}

export function extractResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";

  const shape = result as { output?: unknown; content?: unknown };
  if (typeof shape.content === "string" && shape.content.trim()) return shape.content;
  if (Array.isArray(shape.content)) {
    const text = (shape.content as Array<{ type?: string; text?: string }>)
      .filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join("\n");
    if (text.trim()) return text;
  }
  if (typeof shape.output === "string") return shape.output;
  if (shape.output && typeof shape.output === "object") {
    const nested = (shape.output as { output?: unknown }).output;
    if (typeof nested === "string") return nested;
  }
  return "";
}

export async function setupV2(
  context: OpenCodePluginContextV2,
  options: SetupV2Options = {},
): Promise<() => Promise<void>> {
  const directory = context.location?.directory ?? context.directory;
  if (typeof directory !== "string" || directory === "") {
    console.warn("[memindex] OpenCode plugin skipped: context has no directory");
    return async () => {};
  }
  const ctx: CoreContext = {
    directory,
    client: context.client,
  };

  console.log(`[memindex] OpenCode plugin loading (directory: ${ctx.directory})`);
  const core: MemIndexCore = createCore(ctx);
  const dropped = createDroppedArgumentsTracker();
  const registrations: V2Registration[] = [];

  const replyBySessionId = new Map<string, string>();
  const trackSession = (sessionID: string): void => {
    if (replyBySessionId.has(sessionID)) return;
    if (replyBySessionId.size >= MAX_TRACKED_SESSIONS) {
      const oldest = replyBySessionId.keys().next().value;
      if (oldest !== undefined) replyBySessionId.delete(oldest);
    }
    replyBySessionId.set(sessionID, "");
  };
  const disposeRegistrations = async (): Promise<void> => {
    await Promise.allSettled(registrations.map((registration) => registration.dispose()));
  };
  const register = async (registerHook: () => Promise<V2Registration>): Promise<void> => {
    try {
      registrations.push(await registerHook());
    } catch (error: unknown) {
      await disposeRegistrations();
      throw error;
    }
  };

  const toolDomain = context.tool;
  const sessionDomain = context.session;

  // Pre-validation detection. This registration is deliberately local: register()
  // disposes every prior registration when a hook throws, so a host that does
  // not support execute.before must not tear down the capture hooks below.
  if (toolDomain?.hook) {
    const hook = toolDomain.hook.bind(toolDomain);
    try {
      registrations.push(await hook("execute.before", async (event: V2ToolExecuteBeforeEvent) => {
        // Trace only: never enrich or mutate the event at this hook.
        if (!event?.sessionID) return;
        const named = event.info?.name ?? event.tool;
        if (!isMemIndexTool(event.tool) && !WORK_STATE_WRITE_TOOL.test(named ?? "")) return;
        const input = (event.input ?? {}) as Record<string, unknown>;
        // The call carries its schema in info.input; with none there is no
        // literal required list to check, and therefore no warning.
        const schema: unknown = event.info?.input;
        const missing = missingRequiredKeys(schema, input);
        if (missing.length === 0) return; // before validation: the call may still be repaired or refused by policy
        const sorted = missing.sort();
        // Schema-derived shape only: never the argument bag. One line, bounded,
        // so a verbose description cannot turn the trace into a log flood.
        const hint = schema == null ? undefined : hintForPath(schema, sorted[0] ?? "");
        const boundedHint = hint?.replace(/[\r\n]+/g, " ").slice(0, 200);
        console.warn(`[memindex] pre-validation: ${event.tool} session=${event.sessionID} missing=${sorted.join(",")}${boundedHint ? ` hint=${boundedHint}` : ""}`);
      }));
    } catch (error: unknown) {
      // Best effort: a beta host may not expose this hook yet.
      console.warn("[memindex] execute.before unavailable", error);
    }
  }

  if (toolDomain?.hook) {
    const hook = toolDomain.hook.bind(toolDomain);
    await register(() =>
      hook("execute.after", async (event) => {
        const sessionID = event.sessionID;
        let tool = event.tool;
        if (!sessionID || !tool) return;
        const named = event.info?.name ?? tool;
        const memIndexCall = isMemIndexTool(tool) || WORK_STATE_WRITE_TOOL.test(named ?? "");
        trackSession(sessionID);
        // Current V2 built-ins use these names; the core keeps V1's vocabulary.
        if (tool === "patch") tool = "apply_patch";
        if (tool === "shell") tool = "bash";
        // v2 names the argument bag `input`; `args` is tolerated because the
        // beta shape has moved before.
        let args = (event.input ?? event.args) as Record<string, unknown> | undefined;
        const readResultType = (event.result as { output?: { type?: string } } | null)?.output?.type;
        if (tool === "read" && typeof args?.path === "string"
          && (readResultType === "file" || readResultType === "text-page")
          && !/^[a-z][a-z0-9+.-]*:\/\//i.test(args.path)
          && args.file_path === undefined && args.filePath === undefined) {
          const { path, ...rest } = args;
          args = { ...rest, file_path: path };
        }
        // A failed tool still ran, and its error message is the interesting
        // part; v1 received the same string through `output`.
        const result = event.result;
        const output =
          event.status === "error"
            ? errorMessage(event.error ?? "")
            : extractResultText(result);
        await core.captureTool({ tool, sessionID, args, output,
          ...(typeof event.id === "string" ? { toolUseId: event.id } : {}), failed: event.status === "error",
          ...(tool !== event.tool ? { nativeToolName: event.tool } : {}),
        });
        const trackable = memIndexCall && !event.codemode;
        if (trackable && event.id) {
          await waitForTrackedCall(dropped, event.id);
        }
        const repaired = event.input && typeof event.input === "object" && !Array.isArray(event.input)
          ? event.input
          : undefined;
        const droppedKeys = dropped.consume(
          event.id ?? "",
          sessionID,
          trackable && repaired !== undefined,
          repaired ? Object.keys(repaired) : [],
          declaredKeys(event.info?.input),
        );
        // The observation above holds the host's original error; enrich only
        // the event the model sees, after capture, with its own schema's guidance.
        if (event.status === "error" && memIndexCall) {
          const enriched = enrichValidationError(event, droppedKeys);
          if (enriched && droppedKeys.length > 0) {
            const names = renderKeyList(droppedKeys);
            if (names) {
              console.warn(`[memindex] dropped tool arguments: ${names} status=${event.status}`);
            }
          }
          return;
        }
        if (event.status === "completed" && trackable && droppedKeys.length > 0) {
          const names = renderKeyList(droppedKeys);
          if (!names) return;
          const line = codePointHead(`Ignored unknown argument(s): ${names}`, MAX_ENRICHMENT_CHARS);
          const annotated = appendResultNote(event.result, line);
          if (annotated !== event.result) event.result = annotated;
          console.warn(`[memindex] dropped tool arguments: ${names} status=${event.status}`);
        }
      }),
    );
  }

  if (sessionDomain?.hook) {
    const hook = sessionDomain.hook.bind(sessionDomain);
    await register(() =>
      hook<V2PromptEvent>("prompt", async (event) => {
        const promptText = event?.prompt?.text?.trim();
        if (!event?.sessionID || !promptText) return;
        trackSession(event.sessionID);
        await core.captureUserPrompt(event.sessionID, promptText);
      }),
    );

    await register(() =>
      hook<V2ContextEvent>("context", async (event) => {
        if (!event?.sessionID || !Array.isArray(event.system)) return;
        const memory = (await core.memoryContext(event.sessionID))?.trim();
        if (!memory) return;
        removeMemoryParts(event.system);
        event.system.push({ type: "text", text: `${CONTEXT_TAG_OPEN}\n${memory}\n${CONTEXT_TAG_CLOSE}` });
      }),
    );

    await register(() =>
      hook<V2CompactionEvent>("compaction", (event) => {
        if (event?.sessionID) core.forgetMemoryContext(event.sessionID);
      }),
    );
  }

  if (toolDomain?.transform) {
    const transform = toolDomain.transform.bind(toolDomain);
    await register(() =>
      transform((editor) => {
        editor.add({
          name: "memindex_search",
          description:
            "Search memindex memory database for past observations, sessions, and context",
          input: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query for memory observations" },
            },
            required: ["query"],
          },
          execute: async (input: Record<string, unknown>) => ({
            content: await core.search(String(input?.query || "")),
          }),
        });
      }),
    );
  }

  const summarize = (sessionID: string): void => {
    void core
      .captureSummary(sessionID, { lastAssistantMessage: replyBySessionId.get(sessionID) ?? "" })
      .catch((error: unknown) => console.warn(`[memindex] OpenCode summary failed: ${errorMessage(error)}`));
  };

  const onBusEvent = (event: V2BusEvent): void => {
    const sessionID = event?.data?.sessionID;
    if (!sessionID) return;
    const eventDirectory = event.location?.directory;
    if (eventDirectory && ctx.directory && eventDirectory !== ctx.directory) return;

    switch (event.type) {
      case "session.deleted":
        replyBySessionId.delete(sessionID);
        dropped.forgetSession(sessionID);
        core.forgetSession(sessionID);
        return;
      case "session.tool.called": {
        const id = event.data?.id;
        if (!id) return;
        const input = event.data?.input;
        if (!input || typeof input !== "object" || Array.isArray(input)) return;
        dropped.trackCalled(id, sessionID, Object.keys(input));
        return;
      }
      case "session.text.ended":
        if (replyBySessionId.has(sessionID) && typeof event.data?.text === "string") {
          replyBySessionId.set(sessionID, event.data.text);
        }
        return;
      case "session.execution.succeeded":
      case "session.compaction.ended":
        if (replyBySessionId.has(sessionID)) summarize(sessionID);
        return;
      default:
        return;
    }
  };

  const cleanupController = new AbortController();
  const events = context.event;
  if (events?.subscribe) {
    void consumeBus(
      (subscribeOptions) => events.subscribe!(subscribeOptions),
      onBusEvent,
      cleanupController.signal,
      options.resubscribeDelayMs ?? RESUBSCRIBE_DELAY_MS,
    );
  }

  return async () => {
    cleanupController.abort();
    await disposeRegistrations();
  };
}
