import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getOrCreateWorkerSecret } from "../../src/shared/worker-auth.js";
import { removeTree } from "../../src/shared/safe-remove.js";
import pluginEntry from "../../src/integrations/opencode-plugin/index";
import {
  setupV2,
  extractResultText,
  type OpenCodePluginContextV2,
  type V2BusEvent,
} from "../../src/integrations/opencode-plugin/v2";
import {
  REGISTERED_OPENCODE_HOOKS,
  REGISTERED_OPENCODE_V2_HOOKS,
  REAL_OPENCODE_EVENT_TYPES,
  REAL_OPENCODE_V2_EVENT_TYPES,
} from "../../src/integrations/opencode-plugin/contract";
import { answeringWorkerChallenge } from "../helpers/worker-identity.js";

let dataDir: string;
let previousDataDir: string | undefined;
beforeEach(() => {
  previousDataDir = process.env.MEMINDEX_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), "opencode-v2-worker-"));
  getOrCreateWorkerSecret(dataDir);
  process.env.MEMINDEX_DATA_DIR = dataDir;
});
afterEach(() => {
  if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = previousDataDir;
  removeTree(dataDir, tmpdir());
});

interface RegisteredHook {
  domain: string;
  name: string;
}

class FakeEventStream {
  subscriptions = 0;
  closed = 0;
  subscriptionOptions: Array<{ signal?: AbortSignal; types?: readonly string[] } | undefined> = [];
  private pending:
    | { resolve: (result: IteratorResult<V2BusEvent>) => void; reject: (error: Error) => void }
    | undefined;
  private buffered: V2BusEvent[] = [];

  subscribe = (options?: { signal?: AbortSignal; types?: readonly string[] }): AsyncIterable<V2BusEvent> => {
    this.subscriptions++;
    this.subscriptionOptions.push(options);
    const signal = options?.signal;
    let finished = false;
    const finish = (): IteratorResult<V2BusEvent> => {
      if (!finished) {
        finished = true;
        this.closed++;
      }
      return { done: true, value: undefined };
    };
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<V2BusEvent>> => {
          if (finished || signal?.aborted) return Promise.resolve(finish());
          const event = this.buffered.shift();
          if (event) return Promise.resolve({ done: false, value: event });
          return new Promise((resolve, reject) => {
            const entry = {
              resolve: (result: IteratorResult<V2BusEvent>) => resolve(result.done ? finish() : result),
              reject: (error: Error) => {
                finish();
                reject(error);
              },
            };
            this.pending = entry;
            signal?.addEventListener("abort", () => {
              if (this.pending === entry) this.pending = undefined;
              resolve(finish());
            }, { once: true });
          });
        },
      }),
    };
  };

  get open(): number {
    return this.subscriptions - this.closed;
  }

  send(event: V2BusEvent): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending) pending.resolve({ done: false, value: event });
    else this.buffered.push(event);
  }

  end(): void {
    const pending = this.pending;
    this.pending = undefined;
    pending?.resolve({ done: true, value: undefined });
  }

  fail(error: Error): void {
    const pending = this.pending;
    this.pending = undefined;
    pending?.reject(error);
  }

  get waiting(): boolean {
    return this.pending !== undefined;
  }
}

async function until(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

function createV2Context(
  overrides: Partial<OpenCodePluginContextV2> = {},
): {
  ctx: OpenCodePluginContextV2;
  hooks: RegisteredHook[];
  tools: Array<Record<string, unknown>>;
  disposeCount: () => number;
} {
  const hooks: RegisteredHook[] = [];
  const tools: Array<Record<string, unknown>> = [];
  let disposed = 0;

  const ctx: OpenCodePluginContextV2 = {
    directory: "/tmp/x",
    client: {},
    tool: {
      hook: async (name, _callback) => {
        hooks.push({ domain: "tool", name });
        return { dispose: async () => { disposed++; } };
      },
      transform: async (callback) => {
        hooks.push({ domain: "tool", name: "transform" });
        callback({
          add: (tool) => { tools.push(tool as unknown as Record<string, unknown>); },
        });
        return { dispose: async () => { disposed++; } };
      },
    },
    session: {
      hook: async (name, _callback) => {
        hooks.push({ domain: "session", name });
        return { dispose: async () => { disposed++; } };
      },
    },
    event: {
      subscribe: (options?: { signal?: AbortSignal }) => {
        hooks.push({ domain: "event", name: "subscribe" });
        return new FakeEventStream().subscribe(options);
      },
    },
    ...overrides,
  };

  return { ctx, hooks, tools, disposeCount: () => disposed };
}

describe("OpenCode V2 plugin definition", () => {
  it("default-exports a definition object V2's Schema.Struct accepts", () => {
    const definition = pluginEntry as unknown as Record<string, unknown>;

    expect(typeof definition).toBe("object");
    expect(typeof definition.id).toBe("string");
    expect(definition.id).toBe("memindex");
    expect(typeof definition.setup).toBe("function");
    expect(typeof definition.server).toBe("function");
  });
});

describe("OpenCode V2 hook registration", () => {
  it("registers every V2 hook in the contract", async () => {
    const { ctx, hooks } = createV2Context();
    await setupV2(ctx);

    const registered = hooks.map((h) => `${h.domain}.${h.name}`).sort();
    const expected = REGISTERED_OPENCODE_V2_HOOKS
      .map((h) => `${h.domain}.${h.hook}`)
      .sort();

    expect(registered).toEqual(expected);
  });

  it("covers every capture path the V1 adapter binds", async () => {
    const { ctx, hooks } = createV2Context();
    await setupV2(ctx);
    const registered = new Set(hooks.map((h) => `${h.domain}.${h.name}`));

    expect(registered.has("tool.execute.after")).toBe(true);
    expect(registered.has("session.prompt")).toBe(true);
    expect(registered.has("session.context")).toBe(true);
    expect(registered.has("session.compaction")).toBe(true);
    expect(registered.has("event.subscribe")).toBe(true);
  });

  it("keeps the V1 contract allowlist and the V2 registry in agreement", () => {
    expect(REGISTERED_OPENCODE_HOOKS.length).toBe(5);
    expect(REGISTERED_OPENCODE_V2_HOOKS.length).toBe(7);
    expect(REAL_OPENCODE_EVENT_TYPES).toEqual(["session.idle", "session.deleted"]);
  });

  it("registers the custom search tool through the V2 tool transform", async () => {
    const { ctx, tools } = createV2Context();
    await setupV2(ctx);

    expect(tools.length).toBe(1);
    const tool = tools[0];
    expect(tool.name).toBe("memindex_search");
    expect(typeof tool.description).toBe("string");
    const input = tool.input as { type: string; properties: Record<string, unknown>; required: string[] };
    expect(input.type).toBe("object");
    expect(input.properties).toHaveProperty("query");
    expect(input.required).toEqual(["query"]);
    expect(typeof tool.execute).toBe("function");
  });

  it("disposes every registration and stops the event stream on cleanup", async () => {
    const { ctx, disposeCount } = createV2Context();
    const cleanup = await setupV2(ctx);

    expect(disposeCount()).toBe(0);

    await cleanup();
    expect(disposeCount()).toBe(6);
  });
});

describe("OpenCode V2 graceful degradation", () => {
  it("loads and cleans up on a context with no hook surfaces", async () => {
    const cleanup = await setupV2({ directory: "/tmp/x" });
    expect(typeof cleanup).toBe("function");
    await cleanup();
  });

  it("registers nothing but still returns a cleanup on a partial context", async () => {
    const { ctx, hooks } = createV2Context({
      tool: undefined,
      session: undefined,
      event: undefined,
    });
    const cleanup = await setupV2(ctx);
    expect(hooks.length).toBe(0);
    await expect(cleanup()).resolves.toBeUndefined();
  });
});

describe("OpenCode V2 checkout resolution", () => {
  async function captureCheckout(
    context: Partial<OpenCodePluginContextV2>,
  ): Promise<string | undefined> {
    const originalFetch = globalThis.fetch;
    const posts: Array<Record<string, unknown>> = [];
    globalThis.fetch = answeringWorkerChallenge(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.body) posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    try {
      const cleanup = await setupV2(context);
      for (const callback of promptCallbacks) {
        await callback({ sessionID: "ses_checkout", prompt: { text: "checkout probe" } });
      }
      await cleanup();
      return posts[0]?.cwd as string | undefined;
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  const promptCallbacks: Array<(event: unknown) => Promise<void> | void> = [];
  const recordingSession = {
    hook: async (name: string, callback: (event: unknown) => Promise<void> | void) => {
      if (name === "prompt") promptCallbacks.push(callback);
      return { dispose: async () => {} };
    },
  };

  it("sends the checkout from ctx.location.directory", async () => {
    promptCallbacks.length = 0;
    const cwd = await captureCheckout({
      location: { directory: "C:/repo/sub" },
      session: recordingSession,
    });
    expect(cwd).toBe("C:/repo/sub");
  });

  it("registers nothing and sends no write when location is absent", async () => {
    promptCallbacks.length = 0;
    const cwd = await captureCheckout({ session: recordingSession });
    expect(promptCallbacks.length).toBe(0);
    expect(cwd).toBeUndefined();
  });

  it("registers nothing and sends no write when location.directory is empty", async () => {
    promptCallbacks.length = 0;
    const cwd = await captureCheckout({ location: { directory: "" }, session: recordingSession });
    expect(promptCallbacks.length).toBe(0);
    expect(cwd).toBeUndefined();
  });

  it("ignores a top-level ctx.directory, which V2 does not provide", async () => {
    promptCallbacks.length = 0;
    const cwd = await captureCheckout({
      location: { directory: "C:/repo" },
      directory: "C:/stale-v1-value",
      session: recordingSession,
    } as Partial<OpenCodePluginContextV2>);
    expect(cwd).toBe("C:/repo");
  });
});

describe("OpenCode V2 tool result extraction", () => {
  it("prefers the text content blocks", () => {
    expect(
      extractResultText({
        output: { exit: 0, truncated: false, output: "from output.output" },
        content: [{ type: "text", text: "from content blocks" }],
      }),
    ).toBe("from content blocks");
  });

  it("falls back to a string output", () => {
    expect(extractResultText({ output: "plain output" })).toBe("plain output");
  });

  it("unwraps a nested shell-shaped output", () => {
    expect(extractResultText({ output: { exit: 0, output: "shell stdout" } })).toBe("shell stdout");
  });

  it("reads a plain-string content field", () => {
    expect(extractResultText({ content: "string content", output: { output: "stdout" } })).toBe("string content");
  });

  it("passes a bare string result through", () => {
    expect(extractResultText("already text")).toBe("already text");
  });

  it("returns empty rather than the string 'undefined' for an unusable result", () => {
    expect(extractResultText(undefined)).toBe("");
    expect(extractResultText(null)).toBe("");
    expect(extractResultText({})).toBe("");
  });
});

interface WorkerRequest {
  method: string;
  path: string;
  url: URL;
  body: Record<string, any> | null;
}

type Callback = (event: any) => Promise<void> | void;

function createV2Host(directory = "/work/project") {
  const callbacks = new Map<string, Callback>();
  const tools: Array<Record<string, any>> = [];
  const stream = new FakeEventStream();
  const ctx: OpenCodePluginContextV2 = {
    directory: "",
    location: { directory },
    tool: {
      hook: async (name, callback) => {
        callbacks.set(`tool.${name}`, callback as Callback);
        return { dispose: async () => {} };
      },
      transform: async (callback) => {
        callback({ add: (tool) => { tools.push(tool as Record<string, any>); } });
        return { dispose: async () => {} };
      },
    },
    session: {
      hook: async (name, callback) => {
        callbacks.set(`session.${name}`, callback as Callback);
        return { dispose: async () => {} };
      },
    },
    event: { subscribe: stream.subscribe },
  };
  const call = async (name: string, event: unknown) => {
    const callback = callbacks.get(name);
    if (!callback) throw new Error(`no ${name} callback registered`);
    await callback(event);
  };
  return { ctx, call, stream, tools };
}

function recordWorkerRequests(reply: (url: URL) => Response | undefined = () => undefined) {
  const requests: WorkerRequest[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = answeringWorkerChallenge(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      url,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const custom = reply(url);
    if (custom) return custom;
    if (url.pathname === "/api/context/inject") return new Response("# memory context", { status: 200 });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  return {
    requests,
    to: (path: string) => requests.filter((request) => request.path === path),
    restore: () => { globalThis.fetch = originalFetch; },
  };
}

function busEvent(
  type: string,
  sessionID: string,
  data: Record<string, unknown> = {},
  location: { directory: string } | null = { directory: "/work/project" },
): V2BusEvent {
  return { type, data: { sessionID, ...data }, location };
}

describe("OpenCode V2 event bus", () => {
  let worker: ReturnType<typeof recordWorkerRequests>;
  let cleanups: Array<() => Promise<void>>;
  const originalWarn = console.warn;

  beforeEach(() => {
    worker = recordWorkerRequests();
    cleanups = [];
  });

  afterEach(async () => {
    for (const cleanup of cleanups) await cleanup();
    worker.restore();
    console.warn = originalWarn;
  });

  async function start(host = createV2Host()) {
    cleanups.push(await setupV2(host.ctx, { resubscribeDelayMs: 1 }));
    return host;
  }

  it("summarizes a finished turn with the reply from session.text.ended, even when the event has no location", async () => {
    const host = await start();
    await host.call("session.prompt", { sessionID: "ses_bus_turn", prompt: { text: "Read the parser" } });
    host.stream.send(busEvent("session.text.ended", "ses_bus_turn", { text: "Parser checked", ordinal: 0 }));
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_turn", {}, null));

    await until(() => worker.to("/api/sessions/summarize").length === 1);
    const [init] = worker.to("/api/sessions/init");
    const [summary] = worker.to("/api/sessions/summarize");
    expect(summary.body).toMatchObject({
      contentSessionId: init.body!.contentSessionId,
      last_assistant_message: "Parser checked",
      cwd: "/work/project",
      platform_source: "opencode",
    });
  });

  it("summarizes when a compaction ends, and never on the deprecated session.idle", async () => {
    const host = await start();
    await host.call("session.prompt", { sessionID: "ses_bus_compact", prompt: { text: "Long task" } });
    host.stream.send(busEvent("session.idle", "ses_bus_compact"));
    host.stream.send(busEvent("session.compaction.ended", "ses_bus_compact", { text: "compacted" }));

    await until(() => worker.to("/api/sessions/summarize").length === 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(worker.to("/api/sessions/summarize")).toHaveLength(1);
  });

  it("ignores another checkout's events and sessions it captured nothing for", async () => {
    const host = await start();
    await host.call("session.prompt", { sessionID: "ses_bus_mine", prompt: { text: "Mine" } });
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_mine", {}, { directory: "/work/other" }));
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_unknown", {}, null));
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_mine", {}, null));

    await until(() => worker.to("/api/sessions/summarize").length === 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(worker.to("/api/sessions/summarize")).toHaveLength(1);
  });

  it("forgets a deleted session even when the event has no location", async () => {
    const host = await start();
    await host.call("session.prompt", { sessionID: "ses_bus_deleted", prompt: { text: "Before delete" } });
    await host.call("session.prompt", { sessionID: "ses_bus_kept", prompt: { text: "Kept" } });
    const [deletedInit, keptInit] = worker.to("/api/sessions/init");
    const before = deletedInit.body!.contentSessionId;
    await host.call("session.context", { sessionID: "ses_bus_deleted", system: [] });
    expect(worker.to("/api/context/inject")).toHaveLength(1);

    host.stream.send(busEvent("session.deleted", "ses_bus_deleted", {}, null));
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_deleted", {}, null));
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_kept", {}, null));
    await until(() => worker.to("/api/sessions/summarize").length === 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const summaries = worker.to("/api/sessions/summarize");
    expect(summaries).toHaveLength(1);
    expect(summaries[0].body!.contentSessionId).toBe(keptInit.body!.contentSessionId);

    await host.call("session.prompt", { sessionID: "ses_bus_deleted", prompt: { text: "After delete" } });
    const after = worker.to("/api/sessions/init").at(-1)!.body!.contentSessionId;
    expect(after).toBe(before);
  });

  it("subscribes again after the stream ends or fails", async () => {
    console.warn = () => {};
    const host = await start();
    await host.call("session.prompt", { sessionID: "ses_bus_resubscribe", prompt: { text: "Stay subscribed" } });
    await until(() => host.stream.waiting);

    host.stream.end();
    await until(() => host.stream.subscriptions === 2 && host.stream.waiting);
    expect(host.stream.open).toBe(1);
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_resubscribe"));
    await until(() => worker.to("/api/sessions/summarize").length === 1);

    host.stream.fail(new Error("connection reset"));
    await until(() => host.stream.subscriptions === 3 && host.stream.waiting);
    expect(host.stream.open).toBe(1);
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_resubscribe"));
    await until(() => worker.to("/api/sessions/summarize").length === 2);
  });

  it("closes the stream and stops resubscribing once cleanup runs", async () => {
    const host = createV2Host();
    const cleanup = await setupV2(host.ctx, { resubscribeDelayMs: 1 });
    await host.call("session.prompt", { sessionID: "ses_bus_cleanup", prompt: { text: "Before cleanup" } });
    await until(() => host.stream.waiting);
    expect(host.stream.open).toBe(1);

    await cleanup();
    expect(host.stream.open).toBe(0);

    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_cleanup", {}, null));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(host.stream.subscriptions).toBe(1);
    expect(worker.to("/api/sessions/summarize")).toHaveLength(0);
  });

  it("keeps the cached memory across a finished turn and drops it on compaction", async () => {
    const host = await start();
    const contextEvent = () => ({ sessionID: "ses_bus_cache", system: [] as Array<{ type: string; text?: string }> });
    const injects = () => worker.to("/api/context/inject").length;
    await host.call("session.prompt", { sessionID: "ses_bus_cache", prompt: { text: "Cache me" } });

    await host.call("session.context", contextEvent());
    host.stream.send(busEvent("session.execution.succeeded", "ses_bus_cache", {}, null));
    await until(() => worker.to("/api/sessions/summarize").length === 1);
    await host.call("session.context", contextEvent());
    expect(injects()).toBe(1);

    await host.call("session.compaction", { sessionID: "ses_bus_cache" });
    await host.call("session.context", contextEvent());
    expect(injects()).toBe(2);
  });

  it("reacts only to the event types in the V2 contract", () => {
    const source = readFileSync("src/integrations/opencode-plugin/v2.ts", "utf8");
    const handled = [...source.matchAll(/case "([a-z.]+)":/g)].map((match) => match[1]).sort();
    expect(handled).toEqual([...REAL_OPENCODE_V2_EVENT_TYPES].sort());
  });
});

describe("OpenCode V2 setup failure", () => {
  function failingHost(failure: "reject" | "throw") {
    const stream = new FakeEventStream();
    let registered = 0;
    let disposed = 0;
    const ctx: OpenCodePluginContextV2 = {
      directory: "",
      location: { directory: "/work/project" },
      tool: {
        hook: async () => {
          registered++;
          return { dispose: async () => { disposed++; } };
        },
      },
      session: {
        hook: (name: string) => {
          if (name === "prompt") {
            if (failure === "throw") throw new Error("hook rejected");
            return Promise.reject(new Error("hook rejected"));
          }
          registered++;
          return Promise.resolve({ dispose: async () => { disposed++; } });
        },
      },
      event: { subscribe: stream.subscribe },
    };
    return { ctx, stream, registered: () => registered, disposed: () => disposed };
  }

  for (const failure of ["reject", "throw"] as const) {
    it(`disposes the registrations made before a later one fails (${failure})`, async () => {
      const host = failingHost(failure);
      await expect(setupV2(host.ctx)).rejects.toThrow("hook rejected");
      expect(host.registered()).toBe(2);
      expect(host.disposed()).toBe(2);
      expect(host.stream.subscriptions).toBe(0);
    });
  }
});

describe("OpenCode V2 callbacks drive the worker", () => {
  let worker: ReturnType<typeof recordWorkerRequests>;
  let cleanup: () => Promise<void>;

  beforeEach(() => {
    worker = recordWorkerRequests();
    cleanup = async () => {};
  });

  afterEach(async () => {
    await cleanup();
    worker.restore();
  });

  async function start() {
    const host = createV2Host();
    cleanup = await setupV2(host.ctx);
    return host;
  }

  function toolEvent(sessionID: string, outcome: Record<string, unknown>) {
    return {
      tool: "read",
      sessionID,
      agent: "build",
      messageID: "msg_1",
      id: "call_1",
      input: { filePath: "src/parser.ts" },
      ...outcome,
    };
  }

  it("records a completed tool with its input, its text result and the checkout", async () => {
    const host = await start();
    await host.call("tool.execute.after", toolEvent("ses_cb_tool", {
      status: "completed",
      result: { output: "ignored", content: [{ type: "text", text: "export function parse() {}" }] },
    }));

    const [observation] = worker.to("/api/sessions/observations");
    expect(observation.body).toMatchObject({
      tool_name: "Read",
      tool_input: { filePath: "src/parser.ts" },
      tool_response: "export function parse() {}",
      cwd: "/work/project",
      platform_source: "opencode",
    });
    expect(observation.body!.contentSessionId).toBe("ses_cb_tool");
  });

  it("records a failed tool's error message, from an Error or a plain object", async () => {
    const host = await start();
    await host.call("tool.execute.after", toolEvent("ses_cb_error", {
      status: "error",
      error: { _tag: "Tool.Error", message: "ENOENT: src/parser.ts" },
    }));
    await host.call("tool.execute.after", toolEvent("ses_cb_error", {
      status: "error",
      error: new Error("permission denied"),
    }));

    expect(worker.to("/api/sessions/observations").map((request) => request.body!.tool_response)).toEqual([
      { is_error: true, error: "ENOENT: src/parser.ts" },
      { is_error: true, error: "permission denied" },
    ]);
  });

  it("starts the session with the user's prompt and the checkout", async () => {
    const host = await start();
    await host.call("session.prompt", {
      sessionID: "ses_cb_prompt",
      messageID: "msg_1",
      prompt: { text: "  Read the parser  " },
      delivery: "immediate",
    });

    const [init] = worker.to("/api/sessions/init");
    expect(init.body).toMatchObject({
      prompt: "Read the parser",
      cwd: "/work/project",
      platform_source: "opencode",
    });
    expect(init.body!.contentSessionId).toBe("ses_cb_prompt");
  });

  it("pushes memory onto the system prompt as one tagged text part", async () => {
    const host = await start();
    const event = { sessionID: "ses_cb_context", system: [{ type: "text", text: "base prompt" }] };
    await host.call("session.context", event);

    expect(event.system).toEqual([
      { type: "text", text: "base prompt" },
      { type: "text", text: "<memindex-context>\n# memory context\n</memindex-context>" },
    ]);
    const [inject] = worker.to("/api/context/inject");
    expect(inject.url.searchParams.get("cwd")).toBe("/work/project");
    expect(inject.url.searchParams.get("platformSource")).toBe("opencode");
  });

  it("never stacks a second memory block when the same system list is built again", async () => {
    const host = await start();
    const event = { sessionID: "ses_cb_stack", system: [{ type: "text", text: "base prompt" }] };
    await host.call("session.context", event);
    await host.call("session.context", event);
    await host.call("session.context", event);

    expect(event.system.filter((part) => part.text?.startsWith("<memindex-context>"))).toHaveLength(1);
    expect(event.system[0]).toEqual({ type: "text", text: "base prompt" });
  });

  it("answers memindex_search through the worker's search endpoint", async () => {
    worker.restore();
    worker = recordWorkerRequests((url) =>
      url.pathname === "/api/search/observations"
        ? Response.json({ content: [{ type: "text", text: "1 observation" }] })
        : undefined);
    const host = await start();

    const result = await host.tools[0].execute({ query: "parser" });

    expect(result).toEqual({ content: "1 observation" });
    const [search] = worker.to("/api/search/observations");
    expect(search.url.searchParams.get("query")).toBe("parser");
  });
});

describe("OpenCode V2 setup with a context that is not a plugin context", () => {
  it("returns early with one warning, no banner, and no registrations or worker calls", async () => {
    const worker = recordWorkerRequests();
    const originalLog = console.log;
    const originalWarn = console.warn;
    const logs: string[] = [];
    const warnings: string[] = [];
    console.log = (...args: unknown[]) => { logs.push(args.join(" ")); };
    console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
    let registered = 0;
    try {
      // The shape OpenCode 1.18.35 passes on its extra setup() calls (#4878).
      const hostRegistry = {
        options: {}, agent: {}, aisdk: {}, catalog: {}, command: {},
        integration: {}, plugin: {}, reference: {}, skill: {},
        tool: { hook: async () => { registered++; return { dispose: async () => {} }; } },
      } as unknown as OpenCodePluginContextV2;
      const cleanup = await setupV2(hostRegistry);
      await cleanup();
    } finally {
      console.log = originalLog;
      console.warn = originalWarn;
      worker.restore();
    }
    expect(logs.filter((line) => line.includes("OpenCode plugin loading"))).toEqual([]);
    expect(warnings.length).toBe(1);
    expect(registered).toBe(0);
    expect(worker.requests).toEqual([]);
  });
});

describe("OpenCode V2 dropped arguments", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: {
      list: { type: "string" },
      fields: { type: "object" },
    },
    required: ["list", "fields"],
  };
  let worker: ReturnType<typeof recordWorkerRequests>;
  let cleanups: Array<() => Promise<void>>;
  let warnings: string[];
  let originalWarn: typeof console.warn;

  beforeEach(() => {
    worker = recordWorkerRequests();
    cleanups = [];
    warnings = [];
    originalWarn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
  });

  afterEach(async () => {
    for (const cleanup of cleanups) await cleanup();
    console.warn = originalWarn;
    worker.restore();
  });

  const start = async () => {
    const host = createV2Host("/repo/app");
    cleanups.push(await setupV2(host.ctx, { resubscribeDelayMs: 1 }));
    return host;
  };

  const sendCalled = (host: ReturnType<typeof createV2Host>, input: Record<string, unknown>, id = "call_1") => {
    host.stream.send({
      type: "session.tool.called",
      data: { sessionID: "ses_drop", id, input },
      location: { directory: "/repo/app" },
    });
  };

  const afterEvent = (overrides: Record<string, unknown> = {}) => ({
    id: "call_1",
    status: "completed",
    tool: "memindex_work_state_write",
    sessionID: "ses_drop",
    info: { name: "work_state_write", input: schema },
    input: { list: "probe", fields: { task: "one" } },
    result: { content: [{ type: "text", text: "saved" }] },
    ...overrides,
  });

  it("annotates a successful memindex result when the host dropped an undeclared key", async () => {
    const host = await start();
    sendCalled(host, { list: "probe", fields: { task: "one" }, items: [{ task: "two" }] });
    const event = afterEvent();
    await host.call("tool.execute.after", event);

    expect((event.result as { content: unknown[] }).content[0]).toEqual({
      type: "text",
      text: "Ignored unknown argument(s): items",
    });
    expect(warnings.join("\n")).toContain("dropped tool arguments: items status=completed");
    expect(warnings.join("\n")).not.toContain("two");
  });

  it("names a dropped key when the host hands an Effect Schema instead of a JSON Schema", async () => {
    const effectSchema = Object.assign(() => {}, {
      ast: {
        _tag: "Objects",
        propertySignatures: [
          { name: "list", type: { _tag: "String" } },
          { name: "fields", type: { _tag: "Objects", propertySignatures: [], indexSignatures: [] } },
        ],
        indexSignatures: [],
      },
    });
    const host = await start();
    sendCalled(host, { list: "probe", fields: { task: "one" }, items: [{ task: "two" }] });
    const event = afterEvent({ info: { name: "work_state_write", input: effectSchema } });
    await host.call("tool.execute.after", event);

    expect((event.result as { content: unknown[] }).content[0]).toEqual({
      type: "text",
      text: "Ignored unknown argument(s): items",
    });
    expect(warnings.join("\n")).not.toContain("two");
  });

  it("stays silent for a non-memindex tool or a Code Mode call", async () => {
    const host = await start();
    sendCalled(host, { list: "probe", fields: { task: "one" }, items: [] }, "call_non_mi");
    const nonMi = afterEvent({ id: "call_non_mi", tool: "read", info: { name: "read", input: schema } });
    await host.call("tool.execute.after", nonMi);
    expect((nonMi.result as { content: unknown[] }).content).toEqual([{ type: "text", text: "saved" }]);

    sendCalled(host, { list: "probe", fields: { task: "one" }, items: [] }, "call_cm");
    const cm = afterEvent({ id: "call_cm", codemode: true });
    await host.call("tool.execute.after", cm);
    expect((cm.result as { content: unknown[] }).content).toEqual([{ type: "text", text: "saved" }]);
  });

  it("adds ignored to a validation error after the host dropped the key and subtracts it from undeclared", async () => {
    const host = await start();
    sendCalled(host, { list: "x", fields: 42, items: [{ task: "one" }] }, "call_invalid");
    const original = [
      'Invalid arguments for tool "work_state_write":',
      "- fields: Invalid option: expected object",
      "",
      "Arguments provided:",
      JSON.stringify({ list: "x", fields: 42 }, null, 2),
      "",
      "Update the arguments and call the tool again.",
    ].join("\n");
    const error = { message: original };
    const event = afterEvent({
      id: "call_invalid",
      input: { list: "x", fields: 42 },
      status: "error",
      error,
    });
    await host.call("tool.execute.after", event);

    expect(error.message).toContain("ignored: items");
    expect(error.message).not.toContain("undeclared: items");
    expect(warnings.join("\n")).toContain("dropped tool arguments: items status=error");
  });

  it("subscribes with session.tool.called in the contract types", async () => {
    const host = await start();

    expect(REAL_OPENCODE_V2_EVENT_TYPES).toContain("session.tool.called");
    expect(host.stream.subscriptionOptions.at(-1)?.types).toEqual([
      ...REAL_OPENCODE_V2_EVENT_TYPES,
    ]);
  });
});
