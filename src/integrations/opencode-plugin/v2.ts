import { CONTEXT_TAG_CLOSE, CONTEXT_TAG_OPEN } from "../../utils/context-injection.js";
import { createCore, type MemIndexCore, type CoreContext } from "./core.js";

export const MEMINDEX_PLUGIN_ID = "memindex";

export interface V2Registration {
  dispose(): Promise<void>;
}

export interface V2ToolExecuteAfterEvent {
  id?: string;
  status?: string;
  tool?: string;
  sessionID?: string;
  input?: Record<string, unknown>;
  args?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string } | string;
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
  };
  location?: { directory?: string } | null;
}

export interface SetupV2Options {
  resubscribeDelayMs?: number;
}

const RESUBSCRIBE_DELAY_MS = 10_000;

const MAX_TRACKED_SESSIONS = 1000;

export interface OpenCodePluginContextV2 extends CoreContext {
  location?: { directory?: string; workspaceID?: string };
  tool?: {
    hook?: (
      name: "execute.after",
      callback: (event: V2ToolExecuteAfterEvent) => Promise<void> | void,
    ) => Promise<V2Registration>;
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
    subscribe?: (options?: { signal?: AbortSignal }) => AsyncIterable<V2BusEvent>;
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

async function consumeBus(
  subscribe: (options: { signal: AbortSignal }) => AsyncIterable<V2BusEvent>,
  onEvent: (event: V2BusEvent) => void,
  signal: AbortSignal,
  resubscribeDelayMs: number,
): Promise<void> {
  while (!signal.aborted) {
    try {
      for await (const event of subscribe({ signal })) {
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

  if (toolDomain?.hook) {
    const hook = toolDomain.hook.bind(toolDomain);
    await register(() =>
      hook("execute.after", async (event) => {
        const sessionID = event.sessionID;
        let tool = event.tool;
        if (!sessionID || !tool) return;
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
        core.forgetSession(sessionID);
        return;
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
