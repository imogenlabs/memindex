import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile, writeFile, rm } from "fs/promises";
import { join } from "path";
import { tmpdir } from "os";
import memIndexPlugin, { escapeDynamicTextForChannel, formatObservationMessage } from "./index.js";

let workerSecret: string;
let workerDataDir: string;
const previousDataDir = process.env.MEMINDEX_DATA_DIR;

before(async () => {
  workerDataDir = await mkdtemp(join(tmpdir(), "memindex-openclaw-auth-"));
  workerSecret = randomBytes(32).toString("hex");
  await writeFile(join(workerDataDir, "worker-secret"), workerSecret, { mode: 0o600 });
  process.env.MEMINDEX_DATA_DIR = workerDataDir;
});

after(async () => {
  if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = previousDataDir;
  if (workerDataDir) await rm(workerDataDir, { recursive: true, force: true });
});

function authorizeWorkerWrite(req: IncomingMessage, res: ServerResponse): boolean {
  const path = (req.url || "/").split("?")[0];
  if (req.method === "OPTIONS" || path === "/api/health" || path === "/api/readiness") return true;
  if (req.headers["x-memindex-secret"] === workerSecret) return true;
  res.writeHead(401);
  res.end();
  return false;
}

function createMockApi(pluginConfigOverride: Record<string, any> = {}) {
  const logs: string[] = [];
  const sentMessages: Array<{ to: string; text: string; channel: string; opts?: any }> = [];

  let registeredService: any = null;
  const registeredCommands: Map<string, any> = new Map();
  const eventHandlers: Map<string, Function[]> = new Map();

  const api = {
    id: "memindex",
    name: "MemIndex (Persistent Memory)",
    version: "1.0.0",
    source: "/test/extensions/memindex/dist/index.js",
    config: {},
    pluginConfig: pluginConfigOverride,
    logger: {
      info: (message: string) => { logs.push(message); },
      warn: (message: string) => { logs.push(message); },
      error: (message: string) => { logs.push(message); },
      debug: (message: string) => { logs.push(message); },
    },
    registerService: (service: any) => {
      registeredService = service;
    },
    registerCommand: (command: any) => {
      registeredCommands.set(command.name, command);
    },
    on: (event: string, callback: Function) => {
      if (!eventHandlers.has(event)) {
        eventHandlers.set(event, []);
      }
      eventHandlers.get(event)!.push(callback);
    },
    runtime: {
      channel: {
        telegram: {
          sendMessageTelegram: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "telegram" });
          },
        },
        discord: {
          sendMessageDiscord: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "discord" });
          },
        },
        signal: {
          sendMessageSignal: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "signal" });
          },
        },
        slack: {
          sendMessageSlack: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "slack" });
          },
        },
        whatsapp: {
          sendMessageWhatsApp: async (to: string, text: string, opts?: { verbose: boolean }) => {
            sentMessages.push({ to, text, channel: "whatsapp", opts });
          },
        },
        line: {
          sendMessageLine: async (to: string, text: string) => {
            sentMessages.push({ to, text, channel: "line" });
          },
        },
      },
    },
  };

  return {
    api: api as any,
    logs,
    sentMessages,
    getService: () => registeredService,
    getCommand: (name?: string) => {
      if (name) return registeredCommands.get(name);
      return registeredCommands.get("memindex_feed");
    },
    getEventHandlers: (event: string) => eventHandlers.get(event) || [],
    fireEvent: async (event: string, data: any, ctx: any = {}) => {
      const handlers = eventHandlers.get(event) || [];
      let lastResult: any;
      for (const handler of handlers) {
        lastResult = await handler(data, ctx);
      }
      return lastResult;
    },
  };
}

describe("memIndexPlugin", () => {
  it("registers service, commands, and event handlers on load", () => {
    const { api, logs, getService, getCommand, getEventHandlers } = createMockApi();
    memIndexPlugin(api);

    assert.ok(getService(), "service should be registered");
    assert.equal(getService().id, "memindex-observation-feed");
    assert.ok(getCommand("memindex_feed"), "feed command should be registered");
    assert.ok(getCommand("memindex_status"), "status command should be registered");
    assert.ok(getEventHandlers("session_start").length > 0, "session_start handler registered");
    assert.ok(getEventHandlers("after_compaction").length > 0, "after_compaction handler registered");
    assert.ok(getEventHandlers("before_agent_start").length > 0, "before_agent_start handler registered");
    assert.ok(getEventHandlers("before_prompt_build").length > 0, "before_prompt_build handler registered");
    assert.ok(getEventHandlers("after_tool_call").length > 0, "after_tool_call handler registered");
    assert.equal(getEventHandlers("tool_result_persist").length, 0, "transcript transforms must not duplicate completed observations");
    assert.ok(getEventHandlers("agent_end").length > 0, "agent_end handler registered");
    assert.ok(getEventHandlers("gateway_start").length > 0, "gateway_start handler registered");
    assert.ok(logs.some((l) => l.includes("plugin loaded")));
  });

  describe("service start", () => {
    it("logs disabled when feed not enabled", async () => {
      const { api, logs, getService } = createMockApi({});
      memIndexPlugin(api);

      await getService().start({});
      assert.ok(logs.some((l) => l.includes("feed disabled")));
    });

    it("logs disabled when enabled is false", async () => {
      const { api, logs, getService } = createMockApi({
        observationFeed: { enabled: false },
      });
      memIndexPlugin(api);

      await getService().start({});
      assert.ok(logs.some((l) => l.includes("feed disabled")));
    });

    it("logs misconfigured when channel is missing", async () => {
      const { api, logs, getService } = createMockApi({
        observationFeed: { enabled: true, to: "123" },
      });
      memIndexPlugin(api);

      await getService().start({});
      assert.ok(logs.some((l) => l.includes("misconfigured")));
    });

    it("logs misconfigured when to is missing", async () => {
      const { api, logs, getService } = createMockApi({
        observationFeed: { enabled: true, channel: "telegram" },
      });
      memIndexPlugin(api);

      await getService().start({});
      assert.ok(logs.some((l) => l.includes("misconfigured")));
    });
  });

  describe("service stop", () => {
    it("logs disconnection on stop", async () => {
      const { api, logs, getService } = createMockApi({});
      memIndexPlugin(api);

      await getService().stop({});
      assert.ok(logs.some((l) => l.includes("feed stopped")));
    });
  });

  describe("command handler", () => {
    it("returns not configured when no feedConfig", async () => {
      const { api, getCommand } = createMockApi({});
      memIndexPlugin(api);

      const result = await getCommand().handler({ args: "", channel: "telegram", isAuthorizedSender: true, commandBody: "/memindex_feed", config: {} });
      assert.ok(result.text.includes("not configured"));
    });

    it("returns status when no args", async () => {
      const { api, getCommand } = createMockApi({
        observationFeed: { enabled: true, channel: "telegram", to: "123" },
      });
      memIndexPlugin(api);

      const result = await getCommand().handler({ args: "", channel: "telegram", isAuthorizedSender: true, commandBody: "/memindex_feed", config: {} });
      assert.ok(result.text.includes("Enabled: yes"));
      assert.ok(result.text.includes("Channel: telegram"));
      assert.ok(result.text.includes("Target: 123"));
      assert.ok(result.text.includes("Connection:"));
    });

    it("handles 'on' argument", async () => {
      const { api, logs, getCommand } = createMockApi({
        observationFeed: { enabled: false },
      });
      memIndexPlugin(api);

      const result = await getCommand().handler({ args: "on", channel: "telegram", isAuthorizedSender: true, commandBody: "/memindex_feed on", config: {} });
      assert.ok(result.text.includes("enable requested"));
      assert.ok(logs.some((l) => l.includes("enable requested")));
    });

    it("handles 'off' argument", async () => {
      const { api, logs, getCommand } = createMockApi({
        observationFeed: { enabled: true },
      });
      memIndexPlugin(api);

      const result = await getCommand().handler({ args: "off", channel: "telegram", isAuthorizedSender: true, commandBody: "/memindex_feed off", config: {} });
      assert.ok(result.text.includes("disable requested"));
      assert.ok(logs.some((l) => l.includes("disable requested")));
    });

    it("shows connection state in status output", async () => {
      const { api, getCommand } = createMockApi({
        observationFeed: { enabled: false, channel: "slack", to: "#general" },
      });
      memIndexPlugin(api);

      const result = await getCommand().handler({ args: "", channel: "slack", isAuthorizedSender: true, commandBody: "/memindex_feed", config: {} });
      assert.ok(result.text.includes("Connection: disconnected"));
    });
  });
});

describe("Observation I/O event handlers", () => {
  let workerServer: Server;
  let workerPort: number;
  let receivedRequests: Array<{ method: string; url: string; body: any }> = [];

  function startWorkerMock(): Promise<number> {
    return new Promise((resolve) => {
      workerServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        if (!authorizeWorkerWrite(req, res)) return;
        let body = "";
        req.on("data", (chunk) => { body += chunk.toString(); });
        req.on("end", () => {
          let parsedBody: any = null;
          try { parsedBody = JSON.parse(body); } catch {}

          receivedRequests.push({
            method: req.method || "GET",
            url: req.url || "/",
            body: parsedBody,
          });

          if (req.url === "/api/health") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "ok" }));
            return;
          }

          if (req.url === "/api/sessions/init") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ sessionDbId: 1, promptNumber: 1, skipped: false }));
            return;
          }

          if (req.url === "/api/sessions/observations") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "queued" }));
            return;
          }

          if (req.url === "/api/sessions/summarize") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "queued" }));
            return;
          }

          if (req.url?.startsWith("/api/context/inject")) {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("# MemIndex Context\n\n## Timeline\n- Session 1: Did some work");
            return;
          }

          if (req.url?.startsWith("/api/search/observations")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ content: [{ type: "text", text: "| #12 | Fix JWT refresh |" }] }));
            return;
          }

          if (req.url?.startsWith("/api/context/recent")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ content: [{ type: "text", text: "## Session S4: Added token rotation" }] }));
            return;
          }

          if (req.url?.startsWith("/api/timeline/by-query")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ content: [{ type: "text", text: "Anchor #12: Fix JWT refresh" }] }));
            return;
          }

          if (req.url === "/stream") {
            res.writeHead(200, {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
              Connection: "keep-alive",
            });
            return;
          }

          res.writeHead(404);
          res.end();
        });
      });
      workerServer.listen(0, () => {
        const address = workerServer.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        }
      });
    });
  }

  beforeEach(async () => {
    receivedRequests = [];
    workerPort = await startWorkerMock();
  });

  afterEach(() => {
    workerServer?.close();
  });

  it("session_start sends session init to worker", async () => {
    const { api, logs, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("session_start", {
      sessionId: "test-session-1",
    }, { sessionKey: "agent-1" });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const initRequest = receivedRequests.find((r) => r.url === "/api/sessions/init");
    assert.ok(initRequest, "should send init request to worker");
    assert.equal(initRequest!.body.project, "openclaw");
    assert.ok(initRequest!.body.contentSessionId.startsWith("openclaw-agent-1-"));
    assert.ok(logs.some((l) => l.includes("Session initialized")));
  });

  it("session_start calls init on worker", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("session_start", { sessionId: "test-session-1" }, {});
    await new Promise((resolve) => setTimeout(resolve, 100));

    const initRequests = receivedRequests.filter((r) => r.url === "/api/sessions/init");
    assert.equal(initRequests.length, 1, "should init on session_start");
  });

  it("a compaction in the middle of a turn starts no prompt of its own", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);
    const ctx = { sessionKey: "compact-test" };
    const channel = { channelId: "compact-channel" };
    const prompt = "<private>Read the contract draft.</private>";

    await fireEvent("before_agent_start", { prompt }, ctx);
    await fireEvent("after_compaction", { messageCount: 5, compactedCount: 3 }, { ...ctx, ...channel });
    await fireEvent("after_tool_call", { toolName: "Read", params: {}, result: "contract draft" }, channel);
    await new Promise((resolve) => setTimeout(resolve, 100));

    // The worker files the tool use under the last prompt it was sent, and that prompt decides whether it is private.
    const inits = receivedRequests.filter((r) => r.url === "/api/sessions/init");
    assert.deepEqual(inits.map((r) => r.body.prompt), [prompt]);
    const obs = receivedRequests.filter((r) => r.url === "/api/sessions/observations");
    assert.equal(obs.length, 1, "after_tool_call should post observation");
    assert.equal(
      obs[0].body.contentSessionId,
      inits[0].body.contentSessionId,
      "a channel first seen in the compaction must lead to the same session",
    );
  });

  it("before_agent_start calls init for session privacy check", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("before_agent_start", { prompt: "hello" }, {});
    await new Promise((resolve) => setTimeout(resolve, 100));

    const initRequests = receivedRequests.filter((r) => r.url === "/api/sessions/init");
    assert.equal(initRequests.length, 1, "before_agent_start should init session");
  });

  it("after_tool_call sends observation to worker", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, { sessionKey: "test-agent" });
    await new Promise((resolve) => setTimeout(resolve, 100));

    await fireEvent("after_tool_call", {
      toolName: "Read",
      params: { file_path: "/src/index.ts" },
      result: {
        content: [{ type: "text", text: "file contents here..." }],
      },
    }, { sessionKey: "test-agent" });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const obsRequest = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(obsRequest, "should send observation to worker");
    assert.equal(obsRequest!.body.tool_name, "Read");
    assert.deepEqual(obsRequest!.body.tool_input, { file_path: "/src/index.ts" });
    assert.equal(obsRequest!.body.tool_response, "file contents here...");
    assert.ok(obsRequest!.body.contentSessionId.startsWith("openclaw-test-agent-"));
  });

  it("after_tool_call skips memory_ tools", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("after_tool_call", {
      toolName: "memory_search",
      params: {},
    }, {});

    await new Promise((resolve) => setTimeout(resolve, 100));

    const obsRequest = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(!obsRequest, "should skip memory_ tools");
  });

  it("after_tool_call truncates long responses", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    const longText = "x".repeat(2000);
    await fireEvent("after_tool_call", {
      toolName: "Bash",
      params: { command: "ls" },
      result: {
        content: [{ type: "text", text: longText }],
      },
    }, {});

    await new Promise((resolve) => setTimeout(resolve, 100));

    const obsRequest = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(obsRequest, "should send observation");
    assert.equal(obsRequest!.body.tool_response.length, 1000, "should truncate to 1000 chars");
  });

  it("after_tool_call captures plain-string results and truncates them", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);
    await fireEvent("after_tool_call", {
      toolName: "custom_tool", params: { owned: true }, result: "x".repeat(2000),
    }, { sessionKey: "string-result" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const request = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(request);
    assert.equal(request.body.tool_response, "x".repeat(1000));
    assert.equal(request.body.tool_name, "custom_tool");
    assert.deepEqual(request.body.tool_input, { owned: true });
  });

  it("after_tool_call keeps a failed call's error text", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);
    await fireEvent("after_tool_call", {
      toolName: "read", params: { path: "/x" }, error: "ENOENT: no such file",
    }, { sessionKey: "failed-read" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const request = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(request);
    assert.equal(request.body.tool_name, "Read");
    assert.match(request.body.tool_response, /ENOENT: no such file/);
  });

  it("after_tool_call records a call from a host build that omits params", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);
    await fireEvent("after_tool_call", { toolName: "read", result: "contents" }, { sessionKey: "no-params" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const request = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(request);
    assert.deepEqual(request.body.tool_input, {});
    assert.equal(request.body.tool_response, "contents");
  });

  it("agent_end sends summarize and complete to worker", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, { sessionKey: "summarize-test" });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const turnEndedAt = Date.now();
    await fireEvent("agent_end", {
      messages: [
        { role: "user", content: "help me" },
        { role: "assistant", content: "Here is the solution..." },
      ],
    }, { sessionKey: "summarize-test" });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const summarizeRequest = receivedRequests.find((r) => r.url === "/api/sessions/summarize");
    assert.ok(summarizeRequest, "should send summarize to worker");
    assert.equal(summarizeRequest!.body.last_assistant_message, "Here is the solution...");
    // The worker needs the turn's end to tell a private turn from the last public one.
    const sentAt = summarizeRequest!.body.enqueuedAtEpochMs;
    assert.ok(sentAt >= turnEndedAt && sentAt <= Date.now(), `enqueuedAtEpochMs: ${sentAt}`);
    assert.ok(summarizeRequest!.body.contentSessionId.startsWith("openclaw-summarize-test-"));

    const completeRequest = receivedRequests.find((r) => r.url === "/api/sessions/complete");
    assert.ok(!completeRequest, "should not send complete (worker self-completes)");
  });

  it("agent_end extracts text from array content", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, { sessionKey: "array-content" });
    await new Promise((resolve) => setTimeout(resolve, 100));

    await fireEvent("agent_end", {
      messages: [
        {
          role: "assistant",
          content: [
            { type: "text", text: "First part" },
            { type: "text", text: "Second part" },
          ],
        },
      ],
    }, { sessionKey: "array-content" });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const summarizeRequest = receivedRequests.find((r) => r.url === "/api/sessions/summarize");
    assert.ok(summarizeRequest, "should send summarize");
    assert.equal(summarizeRequest!.body.last_assistant_message, "First part\nSecond part");
  });

  it("uses custom project name from config", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, project: "my-project" });
    memIndexPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, {});
    await new Promise((resolve) => setTimeout(resolve, 100));

    const initRequest = receivedRequests.find((r) => r.url === "/api/sessions/init");
    assert.ok(initRequest, "should send init");
    assert.equal(initRequest!.body.project, "my-project");
  });

  it("memindex_status command reports worker health", async () => {
    const { api, getCommand } = createMockApi({ workerPort });
    memIndexPlugin(api);

    const statusCmd = getCommand("memindex_status");
    assert.ok(statusCmd, "status command should exist");

    const result = await statusCmd.handler({ args: "", channel: "telegram", isAuthorizedSender: true, commandBody: "/memindex_status", config: {} });
    assert.ok(result.text.includes("Status: ok"));
    assert.ok(result.text.includes(`Port: ${workerPort}`));
  });

  it("memindex_status reports unreachable when worker is down", async () => {
    workerServer.close();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const { api, getCommand } = createMockApi({ workerPort: 59999 });
    memIndexPlugin(api);

    const statusCmd = getCommand("memindex_status");
    const result = await statusCmd.handler({ args: "", channel: "telegram", isAuthorizedSender: true, commandBody: "/memindex_status", config: {} });
    assert.ok(result.text.includes("unreachable"));
  });

  for (const [name, args, expected] of [
    ["memindex-search", "jwt", "| #12 | Fix JWT refresh |"],
    ["memindex-recent", "", "## Session S4: Added token rotation"],
    ["memindex-timeline", "jwt", "Anchor #12: Fix JWT refresh"],
  ]) {
    it(`${name} renders the worker's text result`, async () => {
      const { api, getCommand } = createMockApi({ workerPort });
      memIndexPlugin(api);
      const result = await getCommand(name).handler({ args, channel: "telegram", isAuthorizedSender: true, commandBody: "", config: {} });
      assert.ok(result.includes(expected), result);
      assert.ok(!result.includes("No results found."), result);
    });
  }

  it("reuses same contentSessionId for same sessionKey", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("session_start", { sessionId: "s1" }, { sessionKey: "reuse-test" });
    await new Promise((resolve) => setTimeout(resolve, 100));

    await fireEvent("after_tool_call", {
      toolName: "Read",
      params: { file_path: "/src/index.ts" },
      result: { content: [{ type: "text", text: "contents" }] },
    }, { sessionKey: "reuse-test" });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const initRequest = receivedRequests.find((r) => r.url === "/api/sessions/init");
    const obsRequest = receivedRequests.find((r) => r.url === "/api/sessions/observations");
    assert.ok(initRequest && obsRequest, "both requests should exist");
    assert.equal(
      initRequest!.body.contentSessionId,
      obsRequest!.body.contentSessionId,
      "should reuse contentSessionId for same sessionKey"
    );
  });
});

describe("before_prompt_build context injection", () => {
  let workerServer: Server;
  let workerPort: number;
  let receivedRequests: Array<{ method: string; url: string; body: any }> = [];
  let contextResponse = "# MemIndex Context\n\n## Timeline\n- Session 1: Did some work";

  function startWorkerMock(): Promise<number> {
    return new Promise((resolve) => {
      workerServer = createServer((req: IncomingMessage, res: ServerResponse) => {
        if (!authorizeWorkerWrite(req, res)) return;
        let body = "";
        req.on("data", (chunk) => { body += chunk.toString(); });
        req.on("end", () => {
          let parsedBody: any = null;
          try { parsedBody = JSON.parse(body); } catch {}

          receivedRequests.push({
            method: req.method || "GET",
            url: req.url || "/",
            body: parsedBody,
          });

          if (req.url?.startsWith("/api/context/inject")) {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(contextResponse);
            return;
          }

          if (req.url === "/api/sessions/init") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ sessionDbId: 1, promptNumber: 1, skipped: false }));
            return;
          }

          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ status: "ok" }));
        });
      });
      workerServer.listen(0, () => {
        const address = workerServer.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        }
      });
    });
  }

  beforeEach(async () => {
    receivedRequests = [];
    contextResponse = "# MemIndex Context\n\n## Timeline\n- Session 1: Did some work";
    workerPort = await startWorkerMock();
  });

  afterEach(async () => {
    workerServer?.close();
  });

  it("returns appendSystemContext from before_prompt_build", async () => {
    const { api, logs, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    const result = await fireEvent("before_prompt_build", {
      prompt: "Help me write a function",
      messages: [],
    }, { agentId: "main" });

    await new Promise((resolve) => setTimeout(resolve, 200));

    const contextRequest = receivedRequests.find((r) => r.url?.startsWith("/api/context/inject"));
    assert.ok(contextRequest, "should request context from worker");
    assert.ok(contextRequest!.url!.includes("projects=openclaw"));

    assert.ok(result, "should return a result");
    assert.ok(result.appendSystemContext, "should return appendSystemContext");
    assert.ok(result.appendSystemContext.includes("MemIndex Context"), "should contain context");
    assert.ok(result.appendSystemContext.includes("Session 1"), "should contain timeline");
    assert.ok(logs.some((l) => l.includes("Context injected via system prompt")));
  });

  it("does not write MEMORY.md on before_agent_start", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "memindex-test-"));
    try {
      const { api, fireEvent } = createMockApi({ workerPort });
      memIndexPlugin(api);

      await fireEvent("before_agent_start", {
        prompt: "Help me write a function",
      }, { sessionKey: "sync-test", workspaceDir: tmpDir });

      await new Promise((resolve) => setTimeout(resolve, 200));

      let memoryExists = true;
      try {
        await readFile(join(tmpDir, "MEMORY.md"), "utf-8");
      } catch {
        memoryExists = false;
      }
      assert.ok(!memoryExists, "MEMORY.md should not be created by before_agent_start");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not sync MEMORY.md on after_tool_call", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "memindex-test-"));
    try {
      const { api, fireEvent } = createMockApi({ workerPort });
      memIndexPlugin(api);

      await fireEvent("before_agent_start", {
        prompt: "Help me write a function",
      }, { sessionKey: "tool-sync", workspaceDir: tmpDir });

      await new Promise((resolve) => setTimeout(resolve, 200));

      await fireEvent("after_tool_call", {
        toolName: "Read",
        params: { file_path: "/src/app.ts" },
        result: { content: [{ type: "text", text: "file contents" }] },
      }, { sessionKey: "tool-sync" });

      await new Promise((resolve) => setTimeout(resolve, 200));

      const contextRequests = receivedRequests.filter((r) => r.url?.startsWith("/api/context/inject"));
      assert.equal(contextRequests.length, 0, "after_tool_call should not fetch context");

      let memoryExists = true;
      try {
        await readFile(join(tmpDir, "MEMORY.md"), "utf-8");
      } catch {
        memoryExists = false;
      }
      assert.ok(!memoryExists, "MEMORY.md should not be written by after_tool_call");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("skips context injection when syncMemoryFile is false", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFile: false });
    memIndexPlugin(api);

    const result = await fireEvent("before_prompt_build", {
      prompt: "Help me write a function",
      messages: [],
    }, { agentId: "main" });

    await new Promise((resolve) => setTimeout(resolve, 200));

    const contextRequest = receivedRequests.find((r) => r.url?.startsWith("/api/context/inject"));
    assert.ok(!contextRequest, "should not fetch context when injection disabled");
    assert.equal(result, undefined, "should return undefined when injection disabled");
  });

  it("skips context injection for excluded agents", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFileExclude: ["snarf"] });
    memIndexPlugin(api);

    const result = await fireEvent("before_prompt_build", {
      prompt: "Help me",
      messages: [],
    }, { agentId: "snarf" });

    await new Promise((resolve) => setTimeout(resolve, 200));

    const contextRequest = receivedRequests.find((r) => r.url?.startsWith("/api/context/inject"));
    assert.ok(!contextRequest, "should not fetch context for excluded agent");
    assert.equal(result, undefined, "should return undefined for excluded agent");
  });

  it("injects context for non-excluded agents", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, syncMemoryFileExclude: ["snarf"] });
    memIndexPlugin(api);

    const result = await fireEvent("before_prompt_build", {
      prompt: "Help me",
      messages: [],
    }, { agentId: "main" });

    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.ok(result, "should return a result for non-excluded agent");
    assert.ok(result.appendSystemContext, "should inject context for non-excluded agent");
  });

  it("returns undefined when context is empty", async () => {
    contextResponse = "   ";
    const { api, logs, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    const result = await fireEvent("before_prompt_build", {
      prompt: "Help me write a function",
      messages: [],
    }, { agentId: "main" });

    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.equal(result, undefined, "should return undefined for empty context");
    assert.ok(!logs.some((l) => l.includes("Context injected")), "should not log injection for empty context");
  });

  it("uses custom project name in context inject URL", async () => {
    const { api, fireEvent } = createMockApi({ workerPort, project: "my-bot" });
    memIndexPlugin(api);

    await fireEvent("before_prompt_build", {
      prompt: "Help me write a function",
      messages: [],
    }, { agentId: "main" });

    await new Promise((resolve) => setTimeout(resolve, 200));

    const contextRequest = receivedRequests.find((r) => r.url?.startsWith("/api/context/inject"));
    assert.ok(contextRequest, "should request context");
    assert.ok(contextRequest!.url!.includes("projects=my-bot"), "should use custom project name");
  });

  it("includes agent-scoped project in context request", async () => {
    const { api, fireEvent } = createMockApi({ workerPort });
    memIndexPlugin(api);

    await fireEvent("before_prompt_build", {
      prompt: "Help me",
      messages: [],
    }, { agentId: "debugger" });

    await new Promise((resolve) => setTimeout(resolve, 200));

    const contextRequest = receivedRequests.find((r) => r.url?.startsWith("/api/context/inject"));
    assert.ok(contextRequest, "should request context");
    const url = decodeURIComponent(contextRequest!.url!);
    assert.ok(url.includes("openclaw,openclaw-debugger"), "should include both base and agent-scoped projects");
  });
});

describe("SSE stream integration", () => {
  let server: Server;
  let serverPort: number;
  let serverResponses: ServerResponse[] = [];

  function startSSEServer(): Promise<number> {
    return new Promise((resolve) => {
      server = createServer((req: IncomingMessage, res: ServerResponse) => {
        if (!authorizeWorkerWrite(req, res)) return;
        if (req.url !== "/stream") {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        serverResponses.push(res);
      });
      server.listen(0, () => {
        const address = server.address();
        if (address && typeof address === "object") {
          resolve(address.port);
        }
      });
    });
  }

  beforeEach(async () => {
    serverResponses = [];
    serverPort = await startSSEServer();
  });

  afterEach(() => {
    for (const res of serverResponses) {
      try {
        res.end();
      } catch {}
    }
    server?.close();
  });

  it("connects to SSE stream and receives new_observation events", async () => {
    const { api, logs, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "12345" },
    });
    memIndexPlugin(api);

    await getService().start({});

    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.ok(logs.some((l) => l.includes("Connecting to SSE stream")));

    const observation = {
      type: "new_observation",
      observation: {
        id: 1,
        title: "Test Observation",
        subtitle: "Found something interesting",
        type: "discovery",
        project: "test",
        prompt_number: 1,
        narrative: "Discovery observations should keep routine feed messages compact.",
        facts: JSON.stringify(["Routine detail should not be shown"]),
        concepts: JSON.stringify(["compact-feed"]),
        created_at_epoch: Date.now(),
      },
      timestamp: Date.now(),
    };

    for (const res of serverResponses) {
      res.write(`data: ${JSON.stringify(observation)}\n\n`);
    }

    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].channel, "telegram");
    assert.equal(sentMessages[0].to, "12345");
    assert.ok(sentMessages[0].text.includes("Test Observation"));
    assert.ok(sentMessages[0].text.includes("Found something interesting"));
    assert.ok(!sentMessages[0].text.includes("Narrative"));
    assert.ok(!sentMessages[0].text.includes("Routine detail should not be shown"));
    assert.ok(!sentMessages[0].text.includes("compact-feed"));
    assert.ok(sentMessages[0].text.length <= 900);

    await getService().stop({});
  });

  it("keeps important feed messages more complete", async () => {
    const { api, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "12345" },
    });
    memIndexPlugin(api);

    await getService().start({});
    await new Promise((resolve) => setTimeout(resolve, 200));

    for (const res of serverResponses) {
      res.write(
        `data: ${JSON.stringify({
          type: "new_observation",
          observation: {
            id: 2,
            title: "Important Bugfix",
            subtitle: "Fixed a regression",
            type: "bugfix",
            project: "test",
            prompt_number: 1,
            narrative: "This fuller context should stay visible for important feed messages.",
            facts: JSON.stringify([
              "Important fact one is preserved",
              "Important fact two is preserved",
              "Important fact three is preserved",
            ]),
            concepts: JSON.stringify(["important-feed"]),
            created_at_epoch: Date.now(),
          },
          timestamp: Date.now(),
        })}\n\n`
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0].text.includes("Narrative"));
    assert.ok(sentMessages[0].text.includes("This fuller context should stay visible"));
    assert.ok(sentMessages[0].text.includes("Important fact three is preserved"));
    assert.ok(sentMessages[0].text.includes("Concepts: important-feed"));
    assert.ok(sentMessages[0].text.length <= 2200);

    await getService().stop({});
  });

  it("filters out non-observation events", async () => {
    const { api, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "discord", to: "channel-id" },
    });
    memIndexPlugin(api);

    await getService().start({});
    await new Promise((resolve) => setTimeout(resolve, 200));

    for (const res of serverResponses) {
      res.write(`data: ${JSON.stringify({ type: "processing_status", isProcessing: true })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: "session_started", sessionId: "abc" })}\n\n`);
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(sentMessages.length, 0, "non-observation events should be filtered");

    await getService().stop({});
  });

  it("handles observation with null subtitle", async () => {
    const { api, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "999" },
    });
    memIndexPlugin(api);

    await getService().start({});
    await new Promise((resolve) => setTimeout(resolve, 200));

    for (const res of serverResponses) {
      res.write(
        `data: ${JSON.stringify({
          type: "new_observation",
          observation: { id: 2, title: "No Subtitle", subtitle: null },
          timestamp: Date.now(),
        })}\n\n`
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0].text.includes("No Subtitle"));
    assert.ok(!sentMessages[0].text.includes("null"));

    await getService().stop({});
  });

  it("handles observation with null title", async () => {
    const { api, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "999" },
    });
    memIndexPlugin(api);

    await getService().start({});
    await new Promise((resolve) => setTimeout(resolve, 200));

    for (const res of serverResponses) {
      res.write(
        `data: ${JSON.stringify({
          type: "new_observation",
          observation: { id: 3, title: null, subtitle: "Has subtitle" },
          timestamp: Date.now(),
        })}\n\n`
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0].text.includes("Untitled"));

    await getService().stop({});
  });

  it("uses custom workerPort from config", async () => {
    const { api, logs, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "telegram", to: "12345" },
    });
    memIndexPlugin(api);

    await getService().start({});
    await new Promise((resolve) => setTimeout(resolve, 200));

    assert.ok(logs.some((l) => l.includes(`127.0.0.1:${serverPort}`)));

    await getService().stop({});
  });

  it("logs unknown channel type", async () => {
    const { api, logs, sentMessages, getService } = createMockApi({
      workerPort: serverPort,
      observationFeed: { enabled: true, channel: "matrix", to: "room-id" },
    });
    memIndexPlugin(api);

    await getService().start({});
    await new Promise((resolve) => setTimeout(resolve, 200));

    for (const res of serverResponses) {
      res.write(
        `data: ${JSON.stringify({
          type: "new_observation",
          observation: { id: 4, title: "Test", subtitle: null },
          timestamp: Date.now(),
        })}\n\n`
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(sentMessages.length, 0);
    assert.ok(logs.some((l) => l.includes("Unsupported channel type: matrix")));

    await getService().stop({});
  });
});

describe("circuit breaker", () => {
  beforeEach(async () => {
    const { api, fireEvent } = createMockApi({ workerPort: 59999 });
    memIndexPlugin(api);
    await fireEvent("gateway_start", {}, {});
  });

  it("opens after threshold failures and stops further requests", async () => {
    const { api, logs, fireEvent } = createMockApi({ workerPort: 59999 });
    memIndexPlugin(api);
    await fireEvent("gateway_start", {}, {});

    for (let i = 0; i < 4; i++) {
      await fireEvent("before_agent_start", { prompt: "hello" }, { sessionKey: `cb-open-${i}` });
    }

    const logCountBeforeDrop = logs.length;
    await fireEvent("before_agent_start", { prompt: "hello" }, { sessionKey: "cb-drop" });
    const noisyDropLogs = logs.slice(logCountBeforeDrop).filter(
      (l) => l.includes("failed") || l.includes("disabling")
    );
    assert.equal(noisyDropLogs.length, 0, "calls when circuit is open should be silently dropped");
  });

  it("logs individual failures while circuit is closed, then disabling when it opens", async () => {
    const { api, logs, fireEvent } = createMockApi({ workerPort: 59999 });
    memIndexPlugin(api);
    await fireEvent("gateway_start", {}, {});
    const logsAfterReset = logs.length;

    for (let i = 0; i < 3; i++) {
      await fireEvent("before_agent_start", { prompt: "hello" }, { sessionKey: `cb-log-${i}` });
    }

    const newLogs = logs.slice(logsAfterReset);
    assert.ok(newLogs.length > 0, "threshold calls should produce log output");
    const disablingLogs = newLogs.filter((l) => l.includes("disabling requests"));
    assert.equal(disablingLogs.length, 1, "should emit exactly one disabling warning when circuit opens");
    const failureLogs = newLogs.filter((l) => l.includes("failed:"));
    assert.ok(failureLogs.length < 3, "threshold-crossing call should not log an individual failure");
  });

  it("resets on gateway_start, allowing connections again", async () => {
    const { api, logs, fireEvent } = createMockApi({ workerPort: 59999 });
    memIndexPlugin(api);
    await fireEvent("gateway_start", {}, {});

    for (let i = 0; i < 4; i++) {
      await fireEvent("before_agent_start", { prompt: "hello" }, { sessionKey: `cb-reset-${i}` });
    }

    const logCountWhileOpen = logs.length;
    await fireEvent("before_agent_start", { prompt: "hello" }, { sessionKey: "cb-while-open" });
    assert.equal(
      logs.slice(logCountWhileOpen).filter((l) => l.includes("failed") || l.includes("disabling")).length,
      0,
      "call while circuit is open should be silently dropped"
    );

    await fireEvent("gateway_start", {}, {});

    const logCountAfterReset = logs.length;
    await fireEvent("before_agent_start", { prompt: "hello" }, { sessionKey: "cb-after-reset" });
    const newLogs = logs.slice(logCountAfterReset);
    assert.ok(
      newLogs.some((l) => l.includes("failed:") || l.includes("disabling")),
      "should attempt worker connection after gateway_start reset"
    );
  });

  it("HALF_OPEN allows only a single probe — non-2xx keeps circuit open, 2xx closes it", async () => {
    const resetMock = createMockApi({ workerPort: 59999 });
    memIndexPlugin(resetMock.api);
    await resetMock.fireEvent("gateway_start", {}, {});

    for (let i = 0; i < 4; i++) {
      await resetMock.fireEvent("before_agent_start", { prompt: "probe-test" }, { sessionKey: `probe-phase1-${i}` });
    }

    const realDateNow = Date.now.bind(Date);
    Date.now = () => realDateNow() + 31_000;

    try {
      let serverA: Server | null = null;
      const portA: number = await new Promise((resolve) => {
        serverA = createServer((req: IncomingMessage, res: ServerResponse) => {
          if (!authorizeWorkerWrite(req, res)) return;
          res.writeHead(500);
          res.end();
        });
        serverA!.listen(0, () => {
          const addr = serverA!.address();
          resolve((addr as any).port);
        });
      });

      const mockA = createMockApi({ workerPort: portA });
      memIndexPlugin(mockA.api);

      const logCountAtProbe = mockA.logs.length;
      await mockA.fireEvent("before_agent_start", { prompt: "probe" }, { sessionKey: "probe-call-non2xx" });
      await new Promise((resolve) => setTimeout(resolve, 100));

      const probeALogs = mockA.logs.slice(logCountAtProbe);
      assert.ok(
        probeALogs.some((l) => l.includes("disabling") || l.includes("returned 500") || l.includes("Worker POST")),
        "non-2xx probe should keep circuit open (expected disabling or 500 status log)"
      );

      const logCountAfterFailedProbe = mockA.logs.length;
      await mockA.fireEvent("before_agent_start", { prompt: "probe" }, { sessionKey: "probe-concurrent" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const droppedLogs = mockA.logs.slice(logCountAfterFailedProbe).filter(
        (l) => l.includes("failed") || l.includes("disabling")
      );
      assert.equal(droppedLogs.length, 0, "call should be silently dropped while circuit is OPEN again after failed probe");

      serverA!.close();

      const resetMock2 = createMockApi({ workerPort: 59999 });
      memIndexPlugin(resetMock2.api);
      await resetMock2.fireEvent("gateway_start", {}, {});

      Date.now = realDateNow;
      for (let i = 0; i < 4; i++) {
        await resetMock2.fireEvent("before_agent_start", { prompt: "probe-test" }, { sessionKey: `probe-phase4-${i}` });
      }
      Date.now = () => realDateNow() + 31_000;

      let serverB: Server | null = null;
      const portB: number = await new Promise((resolve) => {
        serverB = createServer((req: IncomingMessage, res: ServerResponse) => {
          if (!authorizeWorkerWrite(req, res)) return;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ sessionDbId: 1, promptNumber: 1, skipped: false }));
        });
        serverB!.listen(0, () => {
          const addr = serverB!.address();
          resolve((addr as any).port);
        });
      });

      const mockB = createMockApi({ workerPort: portB });
      memIndexPlugin(mockB.api);

      const logCountBeforeSuccessProbe = mockB.logs.length;
      await mockB.fireEvent("before_agent_start", { prompt: "probe" }, { sessionKey: "probe-call-2xx" });
      await new Promise((resolve) => setTimeout(resolve, 150));

      const successProbeLogs = mockB.logs.slice(logCountBeforeSuccessProbe);
      assert.ok(
        successProbeLogs.some((l) => l.includes("restored") || l.includes("circuit closed")),
        "2xx probe should close the circuit — expected 'restored' or 'circuit closed' log"
      );

      serverB!.close();
    } finally {
      Date.now = realDateNow;
    }
  });
});

describe("observation message escaping", () => {
  const observation = {
    memory_session_id: "s",
    session_id: "s",
    type: "discovery",
    title: "evil [click](https://example.test) in snake_case",
    subtitle: "a *bold* claim about C:\\Users\\me and a stray ] bracket",
    text: null,
    narrative: null,
    facts: null,
    concepts: null,
    files_read: null,
    files_modified: null,
    project: "proj",
  } as any;
  const sourceLabel = () => "src";
  const messageFor = (channel: string) =>
    formatObservationMessage(observation, sourceLabel, escapeDynamicTextForChannel(channel));

  it("escapes Telegram's legacy Markdown characters and nothing else", () => {
    const message = messageFor("telegram");
    assert.ok(message.includes("\\[click](https://example.test)"), message);
    assert.ok(message.includes("snake\\_case"), message);
    assert.ok(message.includes("\\*bold\\*"), message);
    assert.ok(message.includes("C:\\Users\\me"), message);
    assert.ok(message.includes("stray ] bracket"), message);
  });

  it("escapes Discord's markdown characters, backslashes included", () => {
    const message = messageFor("discord");
    assert.ok(message.includes("\\[click\\](https://example.test)"), message);
    assert.ok(message.includes("snake\\_case"), message);
    assert.ok(message.includes("\\*bold\\*"), message);
    assert.ok(message.includes("C:\\\\Users\\\\me"), message);
    assert.ok(message.includes("stray \\] bracket"), message);
  });

  it("escapes Discord's line-start heading and subtext markers while keeping formatter markup", () => {
    const headingObs = {
      ...observation,
      title: "Plain title",
      subtitle: "# Heading\n-# Subtext",
    };
    const message = formatObservationMessage(headingObs, sourceLabel, escapeDynamicTextForChannel("discord"));
    assert.ok(message.includes("**Plain title**"), message);
    assert.ok(message.includes("\\# Heading"), message);
    assert.ok(message.includes("\\-# Subtext"), message);
  });

  it("leaves channels that show backslashes as text unchanged", () => {
    const unescaped = formatObservationMessage(observation, sourceLabel);
    for (const channel of ["slack", "whatsapp", "signal", "imessage", "line"]) {
      assert.equal(messageFor(channel), unescaped, channel);
    }
    assert.ok(unescaped.includes("evil [click](https://example.test) in snake_case"), unescaped);
  });
});
