import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll as after, beforeAll as before, beforeEach, test } from "bun:test";
import { memindex } from "../src/index.ts";
import { buildAgentEventIdempotencyKey } from "../../../../src/storage/postgres/agent-events.ts";
import { CreateAgentEventSchema } from "../../../../src/core/schemas/agent-event.ts";

interface Call {
  authorization: string | undefined;
  name: string;
  arguments: Record<string, unknown>;
}

interface IngestRequest {
  authorization: string | undefined;
  bytes: number;
  body: { v: number; batch: Array<Record<string, any>> };
}

const calls: Call[] = [];
const ingests: IngestRequest[] = [];
const rawEvents: Array<Record<string, any>> = [];
let reply: (call: Call, res: ServerResponse) => void = () => {};
let ingestReply: (request: IngestRequest, res: ServerResponse) => void = () => {};
let baseUrl = "";
const sessionRequests: Array<Record<string, any>> = [];
const callerProjects = new Map<string, string>();
let refuseIsolation = false;
let denySessionWrites = false;
let failProjectDiscovery = false;
let availableProjects: Array<{ id: string; name: string }> | undefined;

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    if (req.url === "/v1/events/batch") {
      const request: IngestRequest = {
        authorization: req.headers.authorization,
        bytes: raw.length,
        body: { v: 1, batch: JSON.parse(raw.toString("utf8")).map((event: any) => {
          rawEvents.push(event);
          assert.equal(CreateAgentEventSchema.safeParse(event).success, true);
          assert.equal(event.sourceType, "hook");
          assert.equal(event.platformSource, "eve");
          assert.equal(typeof event.sourceEventId, "string");
          assert.equal(event.serverSessionId, "hosted-session");
          assert.ok(event.occurredAtEpoch > 1_000_000_000_000);
          return { v: 1, platform: event.platformSource, project: event.projectId, session_id: event.contentSessionId, event: event.eventType, ts: Math.floor(event.occurredAtEpoch / 1000), payload: event.payload, sourceEventId: event.sourceEventId };
        }) },
      };
      ingests.push(request);
      ingestReply(request, res);
      return;
    }
    if (req.url === "/v1/memories") {
      const call = { authorization: req.headers.authorization, name: "remember", arguments: JSON.parse(raw.toString("utf8")) };
      calls.push(call);
      reply(call, res);
      return;
    }
    if (req.url === "/v1/sessions/start") {
      const body = JSON.parse(raw.toString("utf8"));
      sessionRequests.push(body);
      if (denySessionWrites) {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("memory.write required");
        return;
      }
      if (!callerProjects.has(body.metadata.project)) callerProjects.set(body.metadata.project, `caller-project-${callerProjects.size + 1}`);
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ session: { id: "hosted-session", projectId: refuseIsolation ? "account-default" : callerProjects.get(body.metadata.project) } }));
      return;
    }
    assert.equal(req.url, "/v1/mcp");
    const rpc = JSON.parse(raw.toString("utf8"));
    assert.equal(rpc.method, "tools/call");
    const call: Call = {
      authorization: req.headers.authorization,
      name: rpc.params.name,
      arguments: rpc.params.arguments,
    };
    if (call.name === "projects") {
      if (failProjectDiscovery) { res.writeHead(503); res.end("unavailable"); return; }
      sseText(res, JSON.stringify({ projects: availableProjects ?? [
        { id: "account-default", name: "default" },
        ...(!refuseIsolation ? [
          { id: scopeProject, name: scopeName },
          ...[...callerProjects].filter(([name]) => name !== scopeName).map(([name, id]) => ({ id, name })),
        ] : []),
      ] }));
      return;
    }
    calls.push(call);
    reply(call, res);
  });
});

function sseText(res: ServerResponse, text: string, isError = false) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }], isError } })}\n\n`,
  );
}

function accepted(request: IngestRequest, res: ServerResponse) {
  res.writeHead(202, { "content-type": "application/json" });
  res.end(JSON.stringify({ events: request.body.batch.map(() => ({ event: { id: "saved-event" } })) }));
}

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach(() => {
  calls.length = 0;
  ingests.length = 0;
  rawEvents.length = 0;
  sessionRequests.length = 0;
  callerProjects.clear();
  refuseIsolation = false;
  denySessionWrites = false;
  failProjectDiscovery = false;
  availableProjects = undefined;
  reply = (call, res) => {
    if (call.name === "remember") { res.writeHead(201, { "content-type": "application/json" }); res.end(JSON.stringify({ memory: { id: "saved-note", ...call.arguments } })); return; }
    sseText(res, "### [observation:abc] Prefers <tea>\nProject: p");
  };
  ingestReply = accepted;
});

const scope = { key: "v1:scope-key", namespace: "ns", value: "user-1" };
const scopeName = `eve-${createHash("sha256").update(scope.key).digest("hex")}`;
const scopeProject = "caller-project-1";

function userMessage(text: string) {
  return { role: "user", content: [{ type: "text", text }] };
}

function turnContext(text: string, { abortSignal = new AbortController().signal, sequence = 1, memoryScope = scope } = {}) {
  const input = [userMessage(text)];
  return {
    abortSignal,
    memory: { scope: memoryScope, slot: "memory" },
    messages: input,
    operationId: `eve-memory-operation-v1:session-1:${sequence}:turn_${sequence}:turn.started:memory`,
    session: { id: "session-1" },
    turn: { id: `turn_${sequence}`, sequence, input },
  } as never;
}

interface ToolUse {
  id: string;
  name: string;
  input: unknown;
  output: unknown;
}

/** A finished turn the way eve hands it to capture: earlier history, this turn's input, then its steps. */
function completedContext(
  prompt: string,
  toolUses: ToolUse[],
  { sequence = 1, earlier = [] as unknown[], sessionId = "session-1", memoryScope = scope } = {},
) {
  const input = [userMessage(prompt)];
  const steps = toolUses.flatMap((use) => [
    {
      role: "assistant",
      content: [{ type: "tool-call", toolCallId: use.id, toolName: use.name, input: use.input }],
    },
    {
      role: "tool",
      content: [{ type: "tool-result", toolCallId: use.id, toolName: use.name, output: use.output }],
    },
  ]);
  return {
    abortSignal: new AbortController().signal,
    memory: { scope: memoryScope, slot: "memory" },
    messages: [...earlier, ...input, ...steps, { role: "assistant", content: [{ type: "text", text: "Done." }] }],
    operationId: `eve-memory-operation-v1:${sessionId}:${sequence}:turn_${sequence}:turn.completed:memory`,
    session: { id: sessionId },
    turn: { id: `turn_${sequence}`, sequence, input },
  } as never;
}

const toolsContext = { session: { id: "session-1" }, abortSignal: new AbortController().signal, memory: { scope, slot: "memory" } } as never;
const callContext = { abortSignal: new AbortController().signal };

type CallableTools = Record<string, { execute: (input: unknown, ctx: unknown) => Promise<unknown> }>;
async function toolsOf(provider: ReturnType<typeof memindex>): Promise<CallableTools> {
  return (await provider.tools!(toolsContext)) as unknown as CallableTools;
}

async function capture(provider: ReturnType<typeof memindex>, context: never) {
  await provider.capture!["turn.completed"]!(context);
}

const callNamed = (name: string) => calls.find((call) => call.name === name)!;

function quietly<T>(run: () => T | Promise<T>, sink: unknown[] = []): Promise<T> {
  const error = console.error;
  const warn = console.warn;
  console.error = (...args: unknown[]) => sink.push(args);
  console.warn = (...args: unknown[]) => sink.push(args);
  return Promise.resolve()
    .then(run)
    .finally(() => {
      console.error = error;
      console.warn = warn;
    });
}

// The hosted rules (MemIndex hosting src/lib/hooks/envelope.ts and the ingest route).
const HOSTED_EVENTS = ["session-start", "session-init", "observation", "subagent-stop", "turn.completed", "session-end"];
function assertHostedEnvelope(envelope: Record<string, any>) {
  assert.deepEqual(Object.keys(envelope).sort(), ["event", "payload", "platform", "project", "session_id", "sourceEventId", "ts", "v"]);
  assert.equal(envelope.v, 1);
  assert.match(envelope.platform, /^[a-z0-9_-]{1,32}$/);
  assert.ok(HOSTED_EVENTS.includes(envelope.event));
  assert.match(envelope.project, /^[A-Za-z0-9_.-]{1,128}$/);
  assert.ok(envelope.session_id.length >= 1 && envelope.session_id.length <= 256);
  assert.ok(Number.isInteger(envelope.ts) && envelope.ts >= 0);
  const payload = envelope.payload;
  if (envelope.event === "session-init" && payload.prompt !== undefined) assert.ok(payload.prompt.length <= 5_000);
  if (envelope.event === "observation") {
    assert.ok(payload.tool_name.length <= 256);
    assert.ok(payload.tool_use_id.length <= 256);
    assert.ok(JSON.stringify(payload.tool_input ?? null).length <= 40_000);
    assert.ok(JSON.stringify(payload.tool_response ?? null).length <= 40_000);
  }
  if (payload.idempotency_key !== undefined) assert.match(payload.idempotency_key, /^[A-Za-z0-9_.:-]{1,256}$/);
}
function assertHostedRequest(request: IngestRequest) {
  assert.equal(request.body.v, 1);
  assert.ok(request.body.batch.length <= 200);
  assert.ok(request.bytes <= 256 * 1024);
  request.body.batch.forEach(assertHostedEnvelope);
}

const sentEnvelopes = () => ingests.flatMap((request) => request.body.batch);

test("nested literal private regions never leave recall or capture (4867533863)", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const text = "public <private>outer <private>inner</private> confidential prose</private> kept";
  await provider.recall["turn.started"](turnContext(text));
  assert.equal(callNamed("context").arguments.query, "public kept");
  await capture(provider, completedContext(text, [{
    id: "private", name: "bash", input: { command: text }, output: { type: "text", value: text },
  }]));
  const sent = JSON.stringify(sentEnvelopes());
  assert.doesNotMatch(sent, /outer|inner|confidential|private>/);
  assert.match(sent, /public/);
  assert.match(sent, /kept/);
});

test("escaped and mixed nested privacy blocks never leave any turn field (4867594313)", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  for (const region of [
    "&lt;private&gt;OUTER &lt;private&gt;INNER&lt;/private&gt; TAIL&lt;/private&gt;",
    "<private>OUTER &lt;private&gt;INNER&lt;/private&gt; TAIL</private>",
    "<PRIVATE>OUTER <private>INNER</private> TAIL</PRIVATE>",
    "<private>OUTER <private>INNER</private> TAIL",
  ]) {
    const text = `public ${region} kept`;
    await provider.recall["turn.started"](turnContext(text));
    assert.doesNotMatch(JSON.stringify(calls), /OUTER|INNER|TAIL/);
    const context = completedContext(text, [{ id: "privacy", name: "bash", input: { nested: [text] }, output: { type: "json", value: { text } } }]);
    (context as any).messages.push({ role: "assistant", content: text });
    await capture(provider, context);
    assert.doesNotMatch(JSON.stringify(sentEnvelopes()), /OUTER|INNER|TAIL/);
    assert.match(JSON.stringify(sentEnvelopes()), /public/);
  }
});

test("a cut-off private key followed by a whole one leaves no piece in what is sent", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const line = "A1b2+/".repeat(10) + "wxyz";
  const keys = `-----BEGIN RSA PRIVATE KEY-----\n${line}\nshortTail12\n-----BEGIN PRIVATE KEY-----\n${line}\n-----END PRIVATE KEY-----\ndone`;
  await capture(provider, completedContext("read keys", [{
    id: "keys", name: "bash", input: { command: "head -2 a.pem; cat b.pem" }, output: { type: "text", value: keys },
  }]));
  const sent = JSON.stringify(sentEnvelopes());
  assert.ok(!sent.includes("shortTail12"));
  assert.ok(!sent.includes("A1b2+/"));
  assert.match(sent, /\[memindex-redacted\]\\+ndone/);
});

test("quoted assignments in nested tool strings are redacted before JSON encoding (4867533875)", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const password = "exampleQuotedPassword";
  await capture(provider, completedContext("run fixture", [{
    id: "quoted", name: "bash",
    input: { commands: [`password="${password}"`, `api_key='${password}'`] },
    output: { type: "json", value: { result: { command: `password="${password}"` } } },
  }]));
  assert.ok(!JSON.stringify(sentEnvelopes()).includes(password));
  const event = sentEnvelopes().find(event => event.event === "observation")!;
  assert.equal(JSON.parse(event.payload.tool_input).commands.length, 2);
  assert.match(event.payload.tool_response, /result/);
});

test("quoted credentials are removed through their closing quote in text and JSON (4867594307)", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const secret = 'demo,start;middle&tail\\"last';
  const assignment = `password="${secret}"`;
  const text = `safe ${assignment} kept`;
  const encoded = JSON.stringify({ command: assignment, api_key: "demo,start;middle&tail" });
  await provider.recall["turn.started"](turnContext(text));
  assert.equal(callNamed("context").arguments.query, 'safe password="[memindex-redacted]" kept');
  await capture(provider, completedContext(text, [{
    id: "punctuation", name: "bash", input: { command: assignment, api_key: "demo,start;middle&tail" },
    output: { type: "text", value: encoded },
  }]));
  const sent = JSON.stringify(sentEnvelopes());
  for (const fragment of ["demo", "start", "middle", "tail", "last"]) assert.ok(!sent.includes(fragment), fragment);
  assert.match(sent, /kept/);
});

test("refuses to start without an API key", () => {
  assert.throws(() => memindex({ apiKey: undefined }), /MEMINDEX_API_KEY/);
  assert.throws(() => memindex({ apiKey: "  " }), /MEMINDEX_API_KEY/);
});

test("bearer credentials require HTTPS except on loopback (4867594296)", () => {
  for (const origin of ["http://memory.example", "http://192.0.2.1", "ftp://memory.example", "http://localhost.example"]) {
    assert.throws(() => memindex({ apiKey: "fixture", baseUrl: origin }), /HTTPS/);
  }
  for (const origin of [baseUrl, "http://localhost:38701", "http://[::1]:38701", "https://memory.example"]) {
    assert.doesNotThrow(() => memindex({ apiKey: "fixture", baseUrl: origin }));
  }
});

test("stalled recall bodies release the turn with unavailable blocks (4867594326)", async () => {
  const responses: ServerResponse[] = [];
  reply = (_call, res) => {
    responses.push(res);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("event: message\n");
  };
  const controller = new AbortController();
  const provider = memindex({ apiKey: "k", baseUrl });
  let timer: ReturnType<typeof setTimeout>;
  try {
    const result = await quietly(() => Promise.race([
      provider.recall["turn.started"](turnContext("tea", { abortSignal: controller.signal })),
      new Promise<"still blocked">((resolve) => { timer = setTimeout(() => resolve("still blocked"), 3000); }),
    ]));
    assert.notEqual(result, "still blocked", "memory must release the model call without user cancellation");
    assert.equal(controller.signal.aborted, false);
    assert.equal((result as any).messages.length, 2);
    for (const message of (result as any).messages) assert.match(message.content, /unavailable="true"/);
  } finally {
    clearTimeout(timer!);
    controller.abort();
    for (const response of responses) response.destroy();
  }
});

test("a fixed project the ingest endpoint would reject fails at startup while capture is on", () => {
  assert.throws(() => memindex({ apiKey: "k", project: "my agent" }), /cannot receive captured turns/);
  assert.doesNotThrow(() => memindex({ apiKey: "k", project: "my agent", capture: false }));
});

test("fixed project names must survive hosted routing unchanged (4867594289)", () => {
  assert.throws(() => memindex({ apiKey: "k", project: "team/notes", capture: false }), /project.*routing/);
  assert.throws(() => memindex({ apiKey: "k", project: "/notes", capture: false }), /project.*routing/);
  assert.doesNotThrow(() => memindex({ apiKey: "k", project: "my agent", capture: false }));
});

test("old conversations are evicted while recent session resolutions are reused (4867533887)", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const rememberIn = async (sessionId: string) => {
    const tools = await provider.tools!({ ...toolsContext as any, session: { id: sessionId } }) as unknown as CallableTools;
    await tools.remember.execute({ text: "fixture note" }, callContext);
  };
  for (let id = 0; id < 129; id++) await rememberIn(`bounded-session-${id}`);
  const before = sessionRequests.length;
  await rememberIn("bounded-session-128");
  assert.equal(sessionRequests.length, before, "recent conversations should reuse their resolution");
  await rememberIn("bounded-session-0");
  assert.equal(sessionRequests.length, before + 1, "old conversations must not live in the provider cache forever");
});

test("serialized field budgets retain the longest escaped prefix (4867594322)", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  await quietly(() => capture(provider, completedContext("\u0001".repeat(5000), [{
    id: "escaped", name: "bash", input: "\u0001".repeat(5000), output: { type: "text", value: "😀".repeat(5000) },
  }])));
  const prompt = sentEnvelopes()[0].payload.prompt as string;
  const prefix = prompt.split("\n[truncated")[0]!;
  assert.ok(prefix.length >= 900, "escaped prompt content that fits must be retained");
  assert.ok(JSON.stringify(prompt).length <= 6000);
  const longer = prefix + "\u0001\n[truncated by memindex/eve: " + (4999 - prefix.length) + " chars over server max]";
  assert.ok(JSON.stringify(longer).length > 6000, "the next source character must exceed the budget");
  const tool = sentEnvelopes().find(event => event.event === "observation")!.payload;
  assert.ok((tool.tool_input as string).startsWith("\u0001".repeat(900)));
  const keptEmoji = (tool.tool_response as string).split("\n[truncated")[0]!;
  assert.ok(keptEmoji.endsWith("😀"));
});

test("serialized field budgets keep the longest whole-emoji prefix (4867594322 follow-up)", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  await quietly(() => capture(provider, completedContext("short", [{
    id: "emoji", name: "bash", input: "x", output: { type: "text", value: "😀".repeat(5000) },
  }])));
  const tool = sentEnvelopes().find(event => event.event === "observation")!.payload;
  const response = tool.tool_response as string;
  assert.ok(JSON.stringify(response).length <= 6000);
  const kept = response.split("\n[truncated")[0]!;
  const longer = kept + "😀\n[truncated by memindex/eve: " + (10000 - kept.length - 2) + " chars over server max]";
  assert.ok(JSON.stringify(longer).length > 6000, `one more emoji (${kept.length + 2} units) must not fit`);
});

test("an empty-query turn replaces prior recall in Eve's reducer (4867594331)", async () => {
  const { accumulate } = await import("../node_modules/eve/dist/src/reactions/kinds/memory.js");
  const provider = memindex({ apiKey: "k", baseUrl });
  reply = (call, res) => sseText(res, call.name === "context" ? "previous tea topic" : "recent fixture");
  const first = await provider.recall["turn.started"](turnContext("tea"));
  const normalize = (result: any) => result.messages.map((message: any) => ({ content: message.content, itemKey: message.id }));
  const previous = accumulate(null, { cleared: null, result: first, scope: scope.key, turnId: "first" }, normalize(first));
  const searches = calls.filter(call => call.name === "context").length;
  const second = await provider.recall["turn.started"](turnContext("", { sequence: 2 }));
  const current = accumulate(previous as never, { cleared: null, result: second, scope: scope.key, turnId: "second" }, normalize(second));
  assert.doesNotMatch(JSON.stringify(current), /previous tea topic/);
  assert.equal(calls.filter(call => call.name === "context").length, searches, "no empty search should be sent");
});

test("read-only recall needs no writable session and missing projects stay isolated (4867594335)", async () => {
  denySessionWrites = true;
  availableProjects = [{ id: "account-default", name: "default" }, { id: "existing-id", name: "existing" }];
  const all = memindex({ apiKey: "read-only", baseUrl, capture: false, searchAllProjects: true });
  const first = await quietly(() => all.recall["turn.started"](turnContext("tea")));
  assert.ok(first!.messages.every(message => !message.content.includes('unavailable="true"')));
  assert.equal(sessionRequests.length, 0);
  const scoped = memindex({ apiKey: "read-only", baseUrl, project: "existing", capture: false });
  calls.length = 0;
  await scoped.recall["turn.started"](turnContext("tea"));
  const tools = await toolsOf(scoped);
  await tools.search.execute({ query: "tea" }, callContext);
  await tools.timeline.execute({}, callContext);
  await tools.get_observations.execute({ ids: ["note"] }, callContext);
  assert.ok(calls.length >= 5);
  for (const call of calls) assert.equal(call.arguments.projectId, "existing-id");
  assert.equal(sessionRequests.length, 0);
  const missing = memindex({ apiKey: "read-only", baseUrl, project: "absent", capture: false });
  calls.length = 0;
  const empty = await missing.recall["turn.started"](turnContext("tea"));
  assert.ok(empty!.messages.every(message => /No saved memory/.test(message.content)));
  const missingTools = await toolsOf(missing);
  assert.match(JSON.stringify(await missingTools.search.execute({ query: "tea" }, callContext)), /No saved memory/);
  assert.equal(calls.length, 0, "no seed or account-wide fallback for a missing caller project");
  assert.equal(sessionRequests.length, 0);
  await assert.rejects(tools.remember.execute({ text: "note" }, callContext), /memory.write required/);
  assert.equal(sessionRequests.length, 1, "remember must still require write authorization");
});

test("explicit memory tools filter private regions and quoted credentials too", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const tools = await toolsOf(provider);
  const text = 'public <private>hidden <private>inner</private> confidential</private> password="demo;toolSecret"';
  await tools.search.execute({ query: text }, callContext);
  await tools.remember.execute({ text, title: text }, callContext);
  assert.doesNotMatch(JSON.stringify(calls), /hidden|inner|confidential|demo|toolSecret/);
  assert.match(JSON.stringify(calls), /public/);
  const before = calls.length;
  await tools.search.execute({ query: "<private>nothing public</private>" }, callContext);
  assert.equal(calls.length, before, "no empty private-only search");
  await assert.rejects(tools.remember.execute({ text: "<private>nothing public</private>" }, callContext), /no text remains/i);
  assert.equal(calls.length, before, "no private-only note is sent");
});

test("escaped private tags with multiline attributes are removed before sending", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const text = 'public &lt;private\n data-owner="fixture"&gt;confidential&lt;/private&gt; kept';
  await provider.recall["turn.started"](turnContext(text));
  assert.equal(callNamed("context").arguments.query, "public kept");
});

test("recall searches only the scope's own project by default and wraps results as escaped data", async () => {
  const provider = memindex({ apiKey: "secret-key", baseUrl });
  const result = await provider.recall["turn.started"](turnContext("what tea do I like?"));

  assert.deepEqual(calls.map((call) => call.name).sort(), ["context", "recent"]);
  for (const call of calls) assert.equal(call.authorization, "Bearer secret-key");
  assert.deepEqual(callNamed("context").arguments, { query: "what tea do I like?", projectId: scopeProject });

  const message = result?.messages.find((candidate) => candidate.id === "memindex-recall");
  assert.equal(message?.id, "memindex-recall");
  assert.match(message!.content, /^<memindex_recall>\n/);
  assert.match(message!.content, /Prefers &lt;tea&gt;/);
  assert.doesNotMatch(message!.content, /<tea>/);
});

test("every turn injects the newest memory from timeline under the same message id", async () => {
  let timelineReads = 0;
  reply = (call, res) => {
    if (call.name !== "recent") return sseText(res, "found");
    timelineReads += 1;
    if (timelineReads === 1) {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("down");
      return;
    }
    sseText(res, `Memory timeline: read ${timelineReads} <recent>`);
  };
  const provider = memindex({ apiKey: "k", baseUrl });
  const contextOf = (result: Awaited<ReturnType<(typeof provider.recall)["turn.started"]>>) =>
    result!.messages.find((message) => message.id === "memindex-session-context")!;

  // A failed first read is loud, and the next turn reads again instead of keeping it.
  const first = await quietly(() => provider.recall["turn.started"](turnContext("hello", { sequence: 0 })));
  assert.match(contextOf(first).content, /^<memindex_context unavailable="true">.*HTTP 503\. down/);

  for (const sequence of [1, 2]) {
    calls.length = 0;
    const result = await provider.recall["turn.started"](turnContext("and then?", { sequence }));
    assert.deepEqual(calls.map((call) => call.name).sort(), ["context", "recent"]);
    assert.deepEqual(callNamed("recent").arguments, { projectId: scopeProject, limit: 50 });
    assert.deepEqual(result!.messages.map((message) => message.id).sort(), [
      "memindex-recall",
      "memindex-session-context",
    ]);
    const context = contextOf(result);
    assert.match(context.content, /^<memindex_context>\n/);
    assert.match(context.content, new RegExp(`Memory timeline: read ${sequence + 1} &lt;recent&gt;`));
  }
});

test("searchAllProjects reads every project for recall and session context; a fixed project still receives saves", async () => {
  const provider = memindex({ apiKey: "k", baseUrl, project: "my-agent", searchAllProjects: true });
  await provider.recall["turn.started"](turnContext("hello", { sequence: 3 }));
  assert.deepEqual(callNamed("context").arguments, { query: "hello" });
  assert.deepEqual(callNamed("recent").arguments, { limit: 50 });

  calls.length = 0;
  const tools = await toolsOf(provider);
  await tools.remember.execute({ text: "Likes green tea", title: "Tea" }, callContext);
  assert.equal(calls[0].name, "remember");
  assert.deepEqual(calls[0].arguments, {
    content: "Likes green tea",
    projectId: scopeProject,
    platformSource: "eve",
    kind: "note",
    metadata: { source: "eve", slot: "memory", title: "Tea" },
  });
});

test("recall cuts the query to the server's 500-character maximum, keeping the newest text", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  await provider.recall["turn.started"](turnContext(`${"a".repeat(600)}END`));
  const query = callNamed("context").arguments.query as string;
  assert.equal(query.length, 500);
  assert.ok(query.endsWith("END"));
});

test("a turn with no user text runs no search but still gets session context", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const result = await provider.recall["turn.started"](turnContext("   "));
  assert.deepEqual(calls.map((call) => call.name), ["recent"]);
  assert.deepEqual(result!.messages.map((message) => message.id), ["memindex-session-context", "memindex-recall"]);
  assert.match(result!.messages[1]!.content, /No searchable user text/);
});

// A turn's input as eve 0.84.0 and 1.0.0-rc.9 hand it to memory: the trailing
// user-role run of history (activeTurn), every message tagged with `kind`
// (harness/messages.js createUserMessage). eve places the catalog announcement
// just ahead of the turn's input (harness/current-messages.js
// addAnnouncements; its text is execution/catalog/listing.js renderListing
// for an agent with linear, notion and sentry connections) and appends an
// instructions note after it (harness/step/context.js
// takeUserInstructionMessages). Seeded history ending on a user message
// carries `eve.imported`. The announcement placement was reproduced with
// eve's own harness code.
const EVE_CATALOG_ANNOUNCEMENT = [
  "Your connections have more tools than are loaded here. Before saying you have no tool for a task, look for one with eve__search, which searches your own catalog, not the web. Call them with eve__tool({ name, input }).",
  'Connections, whose tools are named <connection>__<tool>; search one connection\'s tools with "<connection>__":',
  "- linear",
  "- notion",
  "- sentry",
].join("\n");
const HUMAN_TEXT = "Run `uname -a` and `date` in your sandbox, then fetch https://example.com and tell me the page title.";
function eveTurnInput(turnId: string) {
  return [
    { role: "user", kind: "user", content: "an earlier conversation's last question", metadata: { "eve.imported": true } },
    { role: "user", kind: "context.state", content: EVE_CATALOG_ANNOUNCEMENT },
    { role: "user", kind: "user", content: HUMAN_TEXT, metadata: { "eve.turn": turnId } },
    { role: "user", kind: "context.instruction", content: [{ type: "text", text: "Answer in French." }] },
  ];
}

test("recall searches for the person's message only, not eve's catalog announcement or other notes", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const input = eveTurnInput("turn_0");
  await provider.recall["turn.started"]({
    abortSignal: new AbortController().signal,
    memory: { scope, slot: "memory" },
    messages: input,
    operationId: "eve-memory-operation-v1:session-1:0:turn_0:turn.started:memory",
    session: { id: "session-1" },
    turn: { id: "turn_0", sequence: 0, input },
  } as never);
  assert.equal(callNamed("context").arguments.query, HUMAN_TEXT);
});

test("the recall query never carries private regions or secrets", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  await provider.recall["turn.started"](
    turnContext("deploy notes <private>my diary entry</private> with api_key=abc123secretvalue please"),
  );
  const query = callNamed("context").arguments.query as string;
  assert.ok(query.includes("deploy notes"), query);
  assert.ok(!query.includes("my diary entry"), query);
  assert.ok(!query.includes("abc123secretvalue"), query);
});

test("capture's prompt is the person's message only, not eve's catalog announcement or other notes", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const input = eveTurnInput("turn_0");
  await capture(provider, {
    abortSignal: new AbortController().signal,
    memory: { scope, slot: "memory" },
    messages: [
      ...input,
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "call_1", toolName: "bash", input: { command: "uname -a && date" } }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "call_1", toolName: "bash", output: { type: "text", value: "Linux" } }] },
      { role: "assistant", content: "page title: Example Domain" },
    ],
    operationId: "eve-memory-operation-v1:session-1:0:turn_0:turn.completed:memory",
    session: { id: "session-1" },
    turn: { id: "turn_0", sequence: 0, input },
  } as never);
  const init = sentEnvelopes().find((envelope) => envelope.event === "session-init")!;
  assert.equal(init.payload.prompt, HUMAN_TEXT);
  assert.doesNotMatch(JSON.stringify(sentEnvelopes()), /eve__search|<connection>__|Answer in French|earlier conversation/);
  assert.deepEqual(
    sentEnvelopes().filter((envelope) => envelope.event === "observation").map((envelope) => envelope.payload.tool_use_id),
    ["turn_0:call_1"],
  );
});

test("a turn whose input is only eve's notes sends no prompt and runs no search", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const input = eveTurnInput("turn_0").filter((message) => message.content !== HUMAN_TEXT);
  const context = {
    abortSignal: new AbortController().signal,
    memory: { scope, slot: "memory" },
    messages: input,
    operationId: "eve-memory-operation-v1:session-1:0:turn_0:turn.started:memory",
    session: { id: "session-1" },
    turn: { id: "turn_0", sequence: 0, input },
  } as never;
  await provider.recall["turn.started"](context);
  assert.deepEqual(calls.map((call) => call.name), ["recent"]);
  await capture(provider, context);
  assert.equal(sentEnvelopes().find((envelope) => envelope.event === "session-init")!.payload.prompt, undefined);
});

test("an unreachable memory service tells the model and logs instead of failing the turn", async () => {
  reply = (_call, res) => {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end("boom");
  };
  const logged: unknown[] = [];
  const provider = memindex({ apiKey: "k", baseUrl });
  const result = await quietly(() => provider.recall["turn.started"](turnContext("hi", { sequence: 0 })), logged);
  assert.equal(result!.messages.length, 2);
  for (const message of result!.messages) assert.match(message.content, /unavailable="true".*HTTP 500\. boom/);
  assert.equal(logged.length, 2);
});

test("an HTML error page is described, not pasted into the model's context", async () => {
  reply = (_call, res) => {
    res.writeHead(502, { "content-type": "text/html" });
    res.end("<html>bad gateway</html>");
  };
  const provider = memindex({ apiKey: "k", baseUrl });
  const result = await quietly(() => provider.recall["turn.started"](turnContext("hi")));
  const content = result!.messages.find((message) => message.id === "memindex-recall")!.content;
  assert.match(content, /HTTP 502\. \(text\/html body, 24 characters\)/);
  assert.doesNotMatch(content, /bad gateway/);
});

test("a cancelled turn propagates instead of reporting memory as unavailable", async () => {
  const controller = new AbortController();
  reply = () => controller.abort();
  const provider = memindex({ apiKey: "k", baseUrl });
  await assert.rejects(
    Promise.resolve(provider.recall["turn.started"](turnContext("hi", { abortSignal: controller.signal }))),
  );
});

test("a read-only key surfaces the server's refusal from remember", async () => {
  reply = (_call, res) => { res.writeHead(403, { "content-type": "text/plain" }); res.end("This connection can read memory but not save to it."); };
  const provider = memindex({ apiKey: "k", baseUrl });
  const tools = await toolsOf(provider);
  await assert.rejects(
    tools.remember.execute({ text: "x" }, callContext),
    /HTTP 403.*This connection can read memory but not save to it/,
  );
});

test("search, timeline and get_observations call real hosting tools with the caller project", async () => {
  reply = (call, res) => sseText(res, call.name === "fetch" ? JSON.stringify({ title: "Tea", text: "green tea" }) : "found");
  const provider = memindex({ apiKey: "k", baseUrl });
  const tools = await toolsOf(provider);
  assert.deepEqual(Object.keys(tools).sort(), ["get_observations", "remember", "search", "timeline"]);
  const id = "a1b2c3d4-e5f6-47a8-b9c0-d1e2f3a4b5c6";
  assert.deepEqual(await tools.search.execute({ query: "tea", limit: 5 }, callContext), { results: "found" });
  await tools.timeline.execute({ anchorId: id, depthBefore: 2, depthAfter: 4 }, callContext);
  await tools.get_observations.execute({ ids: [id] }, callContext);
  assert.deepEqual(calls, [
    { authorization: "Bearer k", name: "search", arguments: { query: "tea", limit: 5, projectId: scopeProject } },
    { authorization: "Bearer k", name: "fetch", arguments: { id, projectId: scopeProject } },
    { authorization: "Bearer k", name: "context", arguments: { query: "Tea", limit: 7, projectId: scopeProject } },
    { authorization: "Bearer k", name: "fetch", arguments: { id, projectId: scopeProject } },
  ]);
});

test("tool schemas carry the hosted limits", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const tools = (await provider.tools!(toolsContext)) as unknown as Record<
    string,
    { inputSchema: { safeParse: (value: unknown) => { success: boolean } } }
  >;
  const id = `observation:${"a".repeat(43)}`;
  assert.equal(tools.search.inputSchema.safeParse({ query: "x", limit: 50 }).success, true);
  assert.equal(tools.search.inputSchema.safeParse({ query: "x", limit: 51 }).success, false);
  assert.equal(tools.timeline.inputSchema.safeParse({ anchorId: id, depthBefore: 20 }).success, true);
  assert.equal(tools.timeline.inputSchema.safeParse({ depthAfter: 21 }).success, false);
  assert.equal(tools.timeline.inputSchema.safeParse({ anchorId: "" }).success, false);
  assert.equal(tools.get_observations.inputSchema.safeParse({ ids: Array(100).fill(id) }).success, true);
  assert.equal(tools.get_observations.inputSchema.safeParse({ ids: Array(101).fill(id) }).success, false);
  assert.equal(tools.get_observations.inputSchema.safeParse({ ids: [] }).success, false);
  assert.equal(tools.get_observations.inputSchema.safeParse({ ids: ["bad/id"] }).success, false);
});

// ---------- capture ----------

test("capture sends session-init, one observation per tool call, and summarize, all valid for hosted ingest", async () => {
  const provider = memindex({ apiKey: "secret-key", baseUrl });
  const context = completedContext("fix the build", [
    { id: "call_1", name: "bash", input: { command: "npm test" }, output: { type: "text", value: "2 passed" } },
    {
      id: "call_2",
      name: "read_file",
      input: { path: "a.ts" },
      output: { type: "json", value: { lines: 3 } },
    },
    { id: "call_3", name: "bash", input: { command: "false" }, output: { type: "error-text", value: "exit 1" } },
  ]);
  await capture(provider, context);

  assert.equal(ingests.length, 1);
  assert.equal(ingests[0].authorization, "Bearer secret-key");
  assertHostedRequest(ingests[0]);
  const batch = ingests[0].body.batch;
  assert.deepEqual(batch.map((envelope) => envelope.event), [
    "session-init",
    "observation",
    "observation",
    "observation",
    "turn.completed",
  ]);
  for (const envelope of batch) {
    assert.equal(envelope.platform, "eve");
    assert.equal(envelope.project, scopeProject);
    assert.equal(envelope.session_id, "session-1");
  }
  const operationId = "eve-memory-operation-v1:session-1:1:turn_1:turn.completed:memory";
  assert.deepEqual(batch[0].payload, { prompt: "fix the build", idempotency_key: `${operationId}:init` });
  assert.deepEqual(batch[1].payload, {
    tool_use_id: "turn_1:call_1",
    tool_name: "bash",
    // Non-string values are sent as their redacted JSON text, as the Cowork client does.
    tool_input: '{"command":"npm test"}',
    tool_response: "2 passed",
  });
  assert.equal(batch[2].payload.tool_response, '{"lines":3}');
  assert.equal(batch[3].payload.tool_response, '{"error":"exit 1"}');
  assert.deepEqual(batch[4].payload, { idempotency_key: `${operationId}:summarize`, prompt: "fix the build", assistant_response: "Done." });
});

test("capture records only this turn's tool calls, never earlier turns' history", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const earlier = [
    userMessage("first"),
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "old", toolName: "bash", input: {} }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "old", toolName: "bash", output: { type: "text", value: "x" } }] },
    { role: "assistant", content: "ok" },
  ];
  await capture(
    provider,
    completedContext("second", [{ id: "new", name: "bash", input: {}, output: { type: "text", value: "y" } }], {
      sequence: 2,
      earlier,
    }),
  );
  const observations = sentEnvelopes().filter((envelope) => envelope.event === "observation");
  assert.deepEqual(observations.map((envelope) => envelope.payload.tool_use_id), ["turn_2:new"]);
});

test("an eve note landing mid-turn does not hide the turn's earlier tool calls", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const context = completedContext("second", [{ id: "before", name: "bash", input: {}, output: { type: "text", value: "x" } }], {
    sequence: 2,
    earlier: [userMessage("first"), { role: "assistant", content: "ok" }],
  }) as unknown as { messages: unknown[] };
  const done = context.messages.pop();
  context.messages.push(
    { role: "user", kind: "task.result", content: [{ type: "text", text: "task finished" }] },
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "after", toolName: "bash", input: {} }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "after", toolName: "bash", output: { type: "text", value: "y" } }] },
    done,
  );
  await capture(provider, context as never);
  const observations = sentEnvelopes().filter((envelope) => envelope.event === "observation");
  assert.deepEqual(observations.map((envelope) => envelope.payload.tool_use_id), ["turn_2:before", "turn_2:after"]);
});

test("a turn whose input is only eve's notes never re-sends an earlier turn's tool calls", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const earlier = [
    userMessage("first"),
    { role: "assistant", content: [{ type: "tool-call", toolCallId: "old", toolName: "bash", input: {} }] },
    { role: "tool", content: [{ type: "tool-result", toolCallId: "old", toolName: "bash", output: { type: "text", value: "x" } }] },
    { role: "assistant", content: "ok" },
  ];
  const input = [{ role: "user", kind: "task.result", content: [{ type: "text", text: "task finished" }] }];
  await capture(provider, {
    abortSignal: new AbortController().signal,
    memory: { scope, slot: "memory" },
    messages: [
      ...earlier,
      ...input,
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "new", toolName: "bash", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "new", toolName: "bash", output: { type: "text", value: "y" } }] },
      { role: "assistant", content: "Done." },
    ],
    operationId: "eve-memory-operation-v1:session-1:2:turn_2:turn.completed:memory",
    session: { id: "session-1" },
    turn: { id: "turn_2", sequence: 2, input },
  } as never);
  const observations = sentEnvelopes().filter((envelope) => envelope.event === "observation");
  assert.deepEqual(observations.map((envelope) => envelope.payload.tool_use_id), ["turn_2:new"]);
  assert.doesNotMatch(JSON.stringify(sentEnvelopes()), /:old"/);
});

test("a tool call without a result is skipped with a warning", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const context = completedContext("approve it", [
    { id: "done", name: "bash", input: {}, output: { type: "text", value: "ok" } },
  ]) as unknown as { messages: unknown[] };
  context.messages.splice(-1, 0, {
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: "waiting", toolName: "deploy", input: {} }],
  });
  const logged: unknown[][] = [];
  await quietly(() => capture(provider, context as never), logged);
  const observations = sentEnvelopes().filter((envelope) => envelope.event === "observation");
  assert.deepEqual(observations.map((envelope) => envelope.payload.tool_use_id), ["turn_1:done"]);
  assert.equal(logged.length, 1);
  assert.match(String(logged[0][0]), /tool call not captured: it has no tool result/);
  assert.deepEqual(logged[0][1], { sessionId: "session-1", toolName: "deploy", toolCallId: "waiting" });
});

test("a tool call ID the model reuses in a later turn is still recorded in that turn", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const reused: ToolUse[] = [{ id: "call_0", name: "bash", input: {}, output: { type: "text", value: "x" } }];
  await capture(provider, completedContext("first", reused, { sequence: 1 }));
  await capture(provider, completedContext("second", reused, { sequence: 2 }));
  const ids = sentEnvelopes()
    .filter((envelope) => envelope.event === "observation")
    .map((envelope) => envelope.payload.tool_use_id);
  assert.deepEqual(ids, ["turn_1:call_0", "turn_2:call_0"]);
});

test("a turn and tool call ID pair over 256 characters gets a stable digest tool_use_id", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const uses: ToolUse[] = [{ id: `c${"x".repeat(255)}`, name: "bash", input: {}, output: { type: "text", value: "x" } }];
  await capture(provider, completedContext("long", uses));
  await capture(provider, completedContext("long", uses));
  const ids = ingests.map((request) => request.body.batch[1].payload.tool_use_id);
  assert.match(ids[0], /^eve-tool-sha256:[0-9a-f]{64}$/);
  assert.equal(ids[0], ids[1]);
  ingests.forEach(assertHostedRequest);
});

test("the slot's own memory tools are never captured", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  await capture(
    provider,
    completedContext("what do I like?", [
      { id: "m1", name: "memory__search", input: { query: "likes" }, output: { type: "json", value: { results: "x" } } },
      { id: "m2", name: "memory__remember", input: { text: "tea" }, output: { type: "json", value: { saved: "ok" } } },
      { id: "b1", name: "bash", input: { command: "ls" }, output: { type: "text", value: "a.ts" } },
    ]),
  );
  const toolNames = sentEnvelopes()
    .filter((envelope) => envelope.event === "observation")
    .map((envelope) => envelope.payload.tool_name);
  assert.deepEqual(toolNames, ["bash"]);
});

test("other memory tools (Cowork's never-send list) are never captured", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const output = { type: "text", value: "x" };
  await capture(
    provider,
    completedContext("recall", [
      { id: "c1", name: "memindex__search", input: {}, output },
      { id: "c2", name: "mcp__memindex__timeline", input: {}, output },
      { id: "c3", name: "mcp__plugin_memindex-pro_memory__search", input: {}, output },
      { id: "c4", name: "memindex__save_memory", input: {}, output },
      { id: "b1", name: "bash", input: {}, output },
    ]),
  );
  const toolNames = sentEnvelopes()
    .filter((envelope) => envelope.event === "observation")
    .map((envelope) => envelope.payload.tool_name);
  assert.deepEqual(toolNames, ["bash"]);
});

test("secrets in prompts, tool inputs and tool results reach ingest redacted; normal text is unchanged", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const stripeKey = `sk_live_${"a1B2".repeat(6)}`;
  const databasePassword = "hunter2-db-pass";
  const bearerToken = "eyZ9aBcDeFgHiJkLmNoPqRsT";
  const apiKeyValue = "zq81-not-a-vendor-shape";
  const envDump = [
    `STRIPE_SECRET=${stripeKey}`,
    `DATABASE_URL=postgres://app:${databasePassword}@db.internal:5432/prod`,
    `curl -H "Authorization: Bearer ${bearerToken}" https://api.example.com`,
    `api_key=${apiKeyValue}`,
  ].join("\n");
  await capture(
    provider,
    completedContext(`deploy with ${stripeKey} please`, [
      {
        id: "env",
        name: "bash",
        input: { command: `psql postgres://app:${databasePassword}@db.internal:5432/prod` },
        output: { type: "text", value: envDump },
      },
      {
        id: "json",
        name: "read_file",
        input: { path: "config.json" },
        output: { type: "json", value: { headers: { authorization: `Bearer ${bearerToken}` }, api_key: apiKeyValue } },
      },
      {
        id: "plain",
        name: "bash",
        input: { command: "npm test" },
        output: { type: "text", value: "2 passed in src/a.ts\nall good" },
      },
    ]),
  );
  assertHostedRequest(ingests[0]);
  const sent = JSON.stringify(ingests[0].body);
  for (const secret of [stripeKey, databasePassword, bearerToken, apiKeyValue]) {
    assert.ok(!sent.includes(secret), `${secret} reached ingest`);
  }
  const [init, env, json, plain] = ingests[0].body.batch;
  assert.equal(init.payload.prompt, "deploy with [memindex-redacted] please");
  assert.equal(env.payload.tool_input, '{"command":"psql postgres://[memindex-redacted]@db.internal:5432/prod"}');
  assert.equal(
    env.payload.tool_response,
    [
      "STRIPE_SECRET=[memindex-redacted]",
      "DATABASE_URL=postgres://[memindex-redacted]@db.internal:5432/prod",
      // Cowork's output exactly: its header pattern takes the space before the marker too.
      'curl -H "Authorization:[memindex-redacted]" https://api.example.com',
      "api_key=[memindex-redacted]",
    ].join("\n"),
  );
  assert.match(json.payload.tool_response, /"authorization":"\[memindex-redacted\]"/);
  assert.match(json.payload.tool_response, /"api_key":"\[memindex-redacted\]"/);
  assert.equal(plain.payload.tool_input, '{"command":"npm test"}');
  assert.equal(plain.payload.tool_response, "2 passed in src/a.ts\nall good");
});

test("a replay with the same operationId sends the same tool_use_id and idempotency_key values", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const uses: ToolUse[] = [{ id: "call_9", name: "bash", input: { command: "ls" }, output: { type: "text", value: "x" } }];
  await capture(provider, completedContext("list files", uses));
  await capture(provider, completedContext("list files", uses));
  assert.equal(ingests.length, 2);
  const identities = ingests.map((request) =>
    request.body.batch.map((envelope) => envelope.payload.idempotency_key ?? envelope.payload.tool_use_id),
  );
  assert.deepEqual(identities[0], identities[1]);
  assert.deepEqual(ingests[0].body.batch.map(e => e.sourceEventId), ingests[1].body.batch.map(e => e.sourceEventId));
  const operationId = "eve-memory-operation-v1:session-1:1:turn_1:turn.completed:memory";
  assert.deepEqual(identities[0], [`${operationId}:init`, "turn_1:call_9", `${operationId}:summarize`]);
});

test("an operationId outside the hosted key format gets a stable digest key", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const sessionId = `s/${"x".repeat(250)}`;
  await capture(provider, completedContext("hi", [], { sessionId }));
  await capture(provider, completedContext("hi", [], { sessionId }));
  const keys = ingests.map((request) => request.body.batch.map((envelope) => envelope.payload.idempotency_key));
  assert.deepEqual(keys[0], keys[1]);
  assert.match(keys[0][0], /^eve-op-sha256:[0-9a-f]{64}:init$/);
  ingests.forEach(assertHostedRequest);
});

test("outage: a 503 throws once, and a later successful turn sends only its own envelopes", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  ingestReply = (_request, res) => {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unavailable" }));
  };
  const logged: unknown[] = [];
  await quietly(
    () =>
      assert.rejects(
        capture(
          provider,
          completedContext("turn during outage", [
            { id: "outage_call", name: "bash", input: {}, output: { type: "text", value: "lost" } },
          ], { sequence: 1 }),
        ),
        /HTTP 503\. \{"error":"unavailable"\}.*not retried: nothing from this turn was confirmed/,
      ),
    logged,
  );
  assert.equal(ingests.length, 1, "exactly one attempt, no retry");
  assert.equal(logged.length, 1);

  ingests.length = 0;
  ingestReply = accepted;
  await capture(
    provider,
    completedContext("turn after recovery", [
      { id: "fresh_call", name: "bash", input: {}, output: { type: "text", value: "ok" } },
    ], { sequence: 2 }),
  );
  assert.equal(ingests.length, 1);
  const batch = ingests[0].body.batch;
  assert.deepEqual(batch.map((envelope) => envelope.event), ["session-init", "observation", "turn.completed"]);
  assert.equal(batch[0].payload.prompt, "turn after recovery");
  assert.equal(batch[1].payload.tool_use_id, "turn_2:fresh_call");
  for (const envelope of batch) {
    assert.doesNotMatch(JSON.stringify(envelope), /outage|:1:turn_1:/);
  }
  // Nothing is sent later on its own either.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(ingests.length, 1);
});

test("a field over the server maximum is cut with an explicit marker and logged, never sent mangled", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const logged: unknown[] = [];
  await quietly(
    () =>
      capture(
        provider,
        completedContext("p".repeat(6_000), [
          { id: "big", name: "read_file", input: { path: "x" }, output: { type: "text", value: `"${"z".repeat(50_000)}` } },
        ]),
      ),
    logged,
  );
  assertHostedRequest(ingests[0]);
  const [init, observation] = ingests[0].body.batch;
  assert.equal(init.payload.prompt.length, 5_000);
  assert.match(init.payload.prompt, /\[truncated by memindex\/eve: \d+ chars over server max\]$/);
  const response = observation.payload.tool_response as string;
  assert.ok(response.startsWith(`"zzz`));
  assert.match(response, /\[truncated by memindex\/eve: \d+ chars over server max\]$/);
  assert.ok(JSON.stringify(response).length <= 40_000);
  assert.equal(logged.length, 2);
});

test("private text in a prompt and in tool fields never reaches ingest, even when a private region crosses the cut", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const privateRegion = (size: number) => `<private>PRIVATE_MARKER ${"s".repeat(size)}</private>`;
  // Each region starts before its field's cut and ends after it, and each field
  // is still over the maximum once the region is gone, so the cut still runs.
  const prompt = `${"p".repeat(4_000)}${privateRegion(3_000)}${"p".repeat(2_000)}`;
  const output = `${"z".repeat(39_000)}${privateRegion(5_000)}${"z".repeat(10_000)}`;
  const input = {
    path: "notes.md",
    note: `kept <system-reminder>REMINDER_MARKER</system-reminder> and &lt;private&gt;ESCAPED_MARKER&lt;/private&gt; ${"i".repeat(45_000)}`,
  };
  const logged: unknown[] = [];
  await quietly(
    () => capture(provider, completedContext(prompt, [{ id: "big", name: "read_file", input, output: { type: "text", value: output } }])),
    logged,
  );
  ingests.forEach(assertHostedRequest);
  const sent = JSON.stringify(ingests.map((request) => request.body));
  assert.doesNotMatch(sent, /PRIVATE_MARKER|REMINDER_MARKER|ESCAPED_MARKER|private>|system-reminder|sss/);
  const [init, observation] = ingests[0].body.batch;
  assert.match(init.payload.prompt, /^p+\n\[truncated by memindex\/eve: \d+ chars over server max\]$/);
  assert.match(observation.payload.tool_response, /^z+\n\[truncated by memindex\/eve: \d+ chars over server max\]$/);
  assert.match(observation.payload.tool_input, /^\{"path":"notes\.md","note":"kept  and  i+\n\[truncated/);
  assert.equal(logged.length, 3, "all three fields were still cut");
});

test("a prompt that is only private text sends no prompt", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  await capture(provider, completedContext("<private>PRIVATE_MARKER</private>", []));
  assert.equal(sentEnvelopes().find((envelope) => envelope.event === "session-init")!.payload.prompt, undefined);
  assert.doesNotMatch(JSON.stringify(sentEnvelopes()), /PRIVATE_MARKER/);
});

const paidEvents = (request: IngestRequest) =>
  request.body.batch.filter((envelope) => envelope.event !== "session-init").length;

test("a turn larger than one request is split under the body limit, in order, summarize last", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const uses: ToolUse[] = Array.from({ length: 12 }, (_, index) => ({
    id: `call_${index}`,
    name: "read_file",
    input: { path: `f${index}`, contents: "中".repeat(10_000) },
    output: { type: "text", value: "文".repeat(10_000) },
  }));
  await quietly(() => capture(provider, completedContext("read everything", uses)));
  assert.ok(ingests.length > 1);
  assert.ok(paidEvents(ingests[0]) < 10, "the body limit, not the paid-event limit, split this turn");
  ingests.forEach(assertHostedRequest);
  const events = sentEnvelopes().map((envelope) => envelope.payload.tool_use_id ?? envelope.event);
  assert.deepEqual(events, ["session-init", ...uses.map((use) => `turn_1:${use.id}`), "turn.completed"]);
});

test("the largest observation the field checks allow still fits one request body", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  // 3-byte UTF-8 text in both JSON fields and the longest allowed identities.
  const sessionId = "会".repeat(256);
  const uses: ToolUse[] = [
    {
      id: "c".repeat(200),
      name: "名".repeat(256),
      input: "中".repeat(60_000),
      output: { type: "text", value: "文".repeat(60_000) },
    },
  ];
  await quietly(() => capture(provider, completedContext("big", uses, { sessionId })));
  ingests.forEach(assertHostedRequest);
  const observationRequest = ingests.find((request) => request.body.batch.some((e) => e.event === "observation"))!;
  // The bounded fields preserve their text and stay within the transport limit.
  assert.ok(observationRequest.bytes > 30_000 && observationRequest.bytes <= 256 * 1024, `${observationRequest.bytes}`);
});

test("25 tool calls go out as requests of at most 10 paid events each, in order, summarize last", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  const uses: ToolUse[] = Array.from({ length: 25 }, (_, index) => ({
    id: `call_${index}`,
    name: "bash",
    input: { command: `echo ${index}` },
    output: { type: "text", value: String(index) },
  }));
  await capture(provider, completedContext("do 25 things", uses));
  ingests.forEach(assertHostedRequest);
  // The hosted route runs only the first 10 paid events of a request right away.
  for (const request of ingests) assert.ok(paidEvents(request) <= 10, `${paidEvents(request)} paid events`);
  assert.deepEqual(ingests.map(paidEvents), [10, 10, 6]);
  const events = sentEnvelopes().map((envelope) => envelope.payload.tool_use_id ?? envelope.event);
  assert.deepEqual(events, ["session-init", ...uses.map((use) => `turn_1:${use.id}`), "turn.completed"]);
  assert.equal(ingests.at(-1)!.body.batch.at(-1)!.event, "turn.completed");
});

test("a later request failing reports what was accepted and what was not, with no retry", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  ingestReply = (request, res) => {
    if (ingests.length === 1) return accepted(request, res);
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unavailable" }));
  };
  const uses: ToolUse[] = Array.from({ length: 25 }, (_, index) => ({
    id: `call_${index}`,
    name: "bash",
    input: {},
    output: { type: "text", value: "x" },
  }));
  const logged: unknown[][] = [];
  await quietly(
    () =>
      assert.rejects(
        capture(provider, completedContext("do 25 things", uses)),
        /HTTP 503\..*not retried: 11 of 27 envelopes were accepted \(requests 1-1 of 3\); 16 are unconfirmed \(request 2 outcome is unknown and 1 request\(s\) after it were not sent\)/,
      ),
    logged,
  );
  assert.equal(ingests.length, 2, "the failed request is not retried and the last is not sent");
  assert.equal(logged.length, 1);
  assert.match(String(logged[0][0]), /11 of 27 envelopes were accepted/);
  assert.doesNotMatch(String(logged[0][0]), /this turn is not recorded/);
  assert.deepEqual(
    { ...(logged[0][1] as Record<string, unknown>), error: undefined },
    {
      error: undefined,
      sessionId: "session-1",
      envelopesAccepted: 11,
      envelopesSentUnconfirmed: 0,
      envelopesUnconfirmed: 16,
      requestsAccepted: 1,
      requestsNotSent: 1,
    },
  );
});

test("a 202 that stored fewer envelopes than were sent is logged once, not thrown or retried", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  ingestReply = (request, res) => {
    res.writeHead(202, { "content-type": "application/json" });
    res.end(JSON.stringify({ events: request.body.batch.slice(2).map(() => ({ event: { id: "saved-event" } })) }));
  };
  const logged: unknown[][] = [];
  await quietly(
    () =>
      capture(
        provider,
        completedContext("two tools", [
          { id: "a", name: "bash", input: {}, output: { type: "text", value: "x" } },
          { id: "b", name: "bash", input: {}, output: { type: "text", value: "y" } },
        ]),
      ),
    logged,
  );
  assert.equal(ingests.length, 1, "not retried");
  assert.equal(logged.length, 1);
  assert.equal(
    logged[0][0],
    "[memindex/eve] capture acknowledged 2 of 4 envelopes sent, not retried; the other 2 were not confirmed by the server",
  );
  assert.deepEqual(logged[0][1], { sessionId: "session-1", request: "1 of 1", envelopesSent: 4, envelopesAccepted: 2 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(ingests.length, 1, "nothing is sent later on its own");
});

test("a 202 whose body has no accepted count is logged as unconfirmed", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  ingestReply = (_request, res) => {
    res.writeHead(202, { "content-type": "application/json" });
    res.end("{}");
  };
  const logged: unknown[][] = [];
  await quietly(() => capture(provider, completedContext("hi", [])), logged);
  assert.equal(ingests.length, 1);
  assert.equal(logged.length, 1);
  assert.match(String(logged[0][0]), /no accepted count; cannot confirm what was stored, not retried/);
  assert.deepEqual(logged[0][1], { sessionId: "session-1", request: "1 of 1", envelopesSent: 2, envelopesAccepted: null });
});

test("a later failure reports the server's accepted counts, not the envelopes sent", async () => {
  const provider = memindex({ apiKey: "k", baseUrl });
  ingestReply = (request, res) => {
    if (ingests.length === 1) {
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ events: request.body.batch.slice(3).map(() => ({ event: { id: "saved-event" } })) }));
      return;
    }
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unavailable" }));
  };
  const uses: ToolUse[] = Array.from({ length: 25 }, (_, index) => ({
    id: `call_${index}`,
    name: "bash",
    input: {},
    output: { type: "text", value: "x" },
  }));
  const logged: unknown[][] = [];
  await quietly(
    () =>
      assert.rejects(
        capture(provider, completedContext("do 25 things", uses)),
        /not retried: 8 of 27 envelopes were accepted \(requests 1-1 of 3\); 16 are unconfirmed \(request 2 outcome is unknown and 1 request\(s\) after it were not sent\); 3 sent in the accepted requests were unconfirmed \(not confirmed by the server\)/,
      ),
    logged,
  );
  assert.equal(ingests.length, 2);
  // One warning for the short first reply, one error for the failure.
  assert.equal(logged.length, 2);
  assert.match(String(logged[0][0]), /capture acknowledged 8 of 11 envelopes sent/);
  assert.deepEqual(
    { ...(logged[1][1] as Record<string, unknown>), error: undefined },
    {
      error: undefined,
      sessionId: "session-1",
      envelopesAccepted: 8,
      envelopesSentUnconfirmed: 3,
      envelopesUnconfirmed: 16,
      requestsAccepted: 1,
      requestsNotSent: 1,
    },
  );
});

test("with capture: false there is no capture handler and nothing reaches ingest", async () => {
  const provider = memindex({ apiKey: "k", baseUrl, capture: false });
  assert.equal(provider.capture, undefined);
  await provider.recall["turn.started"](turnContext("hi", { sequence: 0 }));
  const tools = await toolsOf(provider);
  await tools.remember.execute({ text: "x" }, callContext);
  assert.equal(ingests.length, 0);
});


test("two callers get distinct hosted project IDs on reads, saves, fetches and capture", async () => {
  const provider = memindex({ apiKey: "test-only", baseUrl });
  const other = { ...scope, key: "v1:another-caller", value: "user-2" };
  availableProjects = [
    { id: "account-default", name: "default" },
    { id: scopeProject, name: scopeName },
    { id: "caller-project-2", name: `eve-${createHash("sha256").update(other.key).digest("hex")}` },
  ];
  for (const [index, memoryScope] of [scope, other].entries()) {
    calls.length = 0;
    await provider.recall["turn.started"](turnContext("hello", { memoryScope }));
    const expectedProject = `caller-project-${index + 1}`;
    for (const call of calls) assert.equal(call.arguments.projectId, expectedProject);
    const tools = await provider.tools!({ session: { id: "session-1" }, abortSignal: callContext.abortSignal, memory: { scope: memoryScope, slot: "memory" } } as never) as unknown as CallableTools;
    await tools.remember.execute({ text: "caller note" }, callContext);
    await tools.get_observations.execute({ ids: ["other-project-note"] }, callContext);
    assert.equal(callNamed("remember").arguments.projectId, expectedProject);
    assert.equal(callNamed("fetch").arguments.projectId, expectedProject);
    await capture(provider, completedContext("hello", [], { memoryScope }));
    assert.equal(ingests.at(-1)!.body.batch[0].project, expectedProject);
  }
  assert.equal(sessionRequests[0].metadata.project, scopeName);
  assert.notEqual(sessionRequests[0].externalSessionId, sessionRequests[1].externalSessionId);
});

test("a project-limited key that cannot create caller projects fails closed", async () => {
  refuseIsolation = true;
  const provider = memindex({ apiKey: "test-only", baseUrl });
  await quietly(async () => {
    const result = await provider.recall["turn.started"](turnContext("hello"));
    assert.ok(result!.messages.every(message => message.content.includes("No saved memory for this caller project")));
    await assert.rejects(capture(provider, completedContext("hello", [])), /could not be isolated/);
  });
  assert.equal(calls.length, 0, "no fallback to the shared account project");
  assert.equal(ingests.length, 0);
});


test("a connection lost after capture reports an unknown outcome and never retries", async () => {
  const provider = memindex({ apiKey: "test-only", baseUrl });
  ingestReply = (_request, res) => res.destroy();
  await quietly(() => assert.rejects(capture(provider, completedContext("record me", [])), /outcome.*unknown/));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(ingests.length, 1);
});


test("hosted event deduplication records a replay only once even at a different timestamp", async () => {
  const provider = memindex({ apiKey: "test-only", baseUrl });
  await capture(provider, completedContext("remember the work", [
    { id: "same-call", name: "bash", input: { command: "pwd" }, output: { type: "text", value: "/test" } },
  ]));
  await capture(provider, completedContext("remember the work", [
    { id: "same-call", name: "bash", input: { command: "pwd" }, output: { type: "text", value: "/test" } },
  ]));
  const stored = new Set<string>();
  for (const [index, event] of rawEvents.entries()) {
    stored.add(buildAgentEventIdempotencyKey({
      teamId: "test-team", projectId: event.projectId,
      sourceAdapter: event.sourceType, sourceEventId: event.sourceEventId,
      platformSource: event.platformSource, contentSessionId: event.contentSessionId,
      eventType: event.eventType, payload: event.payload,
      occurredAt: event.occurredAtEpoch + index * 10_000,
    }));
  }
  assert.equal(rawEvents.length, 6);
  assert.equal(stored.size, 3, "prompt, tool result and summary each have one hosted dedupe identity");
  assert.notEqual(rawEvents[0].sourceEventId, rawEvents[1].sourceEventId);
});


test("a tool-less turn records its cleaned prompt and assistant answer exactly once", async () => {
  const provider = memindex({ apiKey: "test-only", baseUrl });
  const context = completedContext("remember tea", []) as any;
  context.messages[context.messages.length - 1].content = [
    { type: "text", text: "You prefer green tea. <private>do not store this</private> api_key=not-a-real-secret" },
    { type: "reasoning", text: "hidden reasoning" },
  ];
  await capture(provider, context as never);
  const completion = rawEvents.find(event => event.eventType === "turn.completed");
  assert.ok(completion, "hosting needs a completed-turn event, not an empty upstream summary marker");
  assert.equal(completion.payload.prompt, "remember tea");
  assert.equal(completion.payload.assistant_response, "You prefer green tea.  api_key=[memindex-redacted]");
  assert.doesNotMatch(JSON.stringify(rawEvents), /do not store this|not-a-real-secret|hidden reasoning/);
  assert.equal(rawEvents.filter(event => event.eventType === "turn.completed").length, 1);
});

test("memory tools are available during a hosting outage and fail only when called", async () => {
  failProjectDiscovery = true;
  const provider = memindex({ apiKey: "test-only", baseUrl });
  const tools = await toolsOf(provider);
  assert.equal(typeof tools.search.execute, "function");
  assert.equal(sessionRequests.length, 0, "loading tool definitions must not make network requests");
  await assert.rejects(tools.search.execute({ query: "tea" }, callContext), /HTTP 503/);
});

test("large tool input keeps its outcome inside hosting's generation payload limit", async () => {
  const provider = memindex({ apiKey: "test-only", baseUrl });
  await quietly(() => capture(provider, completedContext("inspect", [
    { id: "large-input", name: "bash", input: { text: "i".repeat(25_000) }, output: { type: "text", value: "DISTINCT_OUTCOME" } },
  ])));
  const observation = rawEvents.find(event => event.eventType === "observation")!;
  assert.ok(JSON.stringify(observation.payload).length <= 16_384);
  assert.ok(JSON.stringify(observation.payload).slice(0, 16_384).includes("DISTINCT_OUTCOME"));
});

test("escaped prompt characters cannot push completed-turn data past the generation cap", async () => {
  const provider = memindex({ apiKey: "test-only", baseUrl });
  await quietly(() => capture(provider, completedContext("\u0001".repeat(5_000), [])));
  for (const event of rawEvents) assert.ok(JSON.stringify(event.payload).length <= 16_384);
});
