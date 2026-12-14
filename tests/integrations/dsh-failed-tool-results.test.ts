import { afterEach, describe, expect, it } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WorkerClient } from "../../src/integrations/dsh-plugin/worker.js";
import { applyMemoryHooks } from "../../src/integrations/dsh-plugin/hooks.js";
import { identityProofFor } from "../helpers/worker-identity.js";

let server: Server | undefined;
afterEach(() => new Promise<void>(resolve => (server ? server.close(() => resolve()) : resolve())));

async function harness(options: { ingest: boolean; names?: string[]; platformSource?: string }) {
  const savePosts: Array<{ url: string; body: any }> = [];
  const waiters: Array<() => void> = [];
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/api/health")) {
        res.end(JSON.stringify({ status: "ok", ...identityProofFor(`http://127.0.0.1${req.url}`) }));
        return;
      }
      if (req.url === "/api/memory/save") {
        savePosts.push({ url: req.url, body: JSON.parse(raw || "{}") });
        for (const notify of waiters.splice(0)) notify();
      }
      res.end(JSON.stringify({ success: true, id: savePosts.length, title: "t", project: "proj", message: "saved" }));
    });
  });
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", () => resolve()));
  const worker = new WorkerClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, timeoutMs: 2000 });
  const handlers: Record<string, Function> = {};
  applyMemoryHooks({ on: (event: string, handler: Function) => { handlers[event] = handler; } } as any, worker, {
    platformSource: options.platformSource ?? "dsh",
    injectContext: false,
    ingest: options.ingest,
    summarize: false,
    toolFilter: { names: options.names ?? ["read", "bash"] },
  });
  const waitForSave = async (count: number) => {
    const deadline = Date.now() + 3000;
    while (savePosts.length < count) {
      if (Date.now() > deadline) throw new Error(`expected ${count} saves, got ${savePosts.length}`);
      await new Promise<void>(resolve => {
        waiters.push(resolve);
        setTimeout(resolve, Math.min(20, Math.max(1, deadline - Date.now())));
      });
    }
  };
  return { savePosts, handlers, waitForSave };
}

describe("DSH plugin failed tool capture (opt-in ingest)", () => {
  const agent = { session: { id: "s1", header: { cwd: "/tmp/proj" } } };

  it("does not register tools/result when ingest is false", async () => {
    const { handlers } = await harness({ ingest: false });
    expect(handlers["tools/result"]).toBeUndefined();
  });

  it("saves a failed DSH result with is_error and bounded validationIssues", async () => {
    const { savePosts, handlers, waitForSave } = await harness({ ingest: true });
    await handlers["tools/result"](
      { name: "read", agent },
      { isError: true, content: [{ type: "text", text: 'Error: invalid arguments: missing required property "fields"; file_path must be a non-empty string' }] },
    );
    await waitForSave(1);
    expect(savePosts[0].body).toMatchObject({
      text: '[read] Error: invalid arguments: missing required property "fields"; file_path must be a non-empty string',
      metadata: {
        platformSource: "dsh",
        is_error: true,
        validationIssues: [
          { path: "fields", message: "Missing key" },
          { path: "file_path", message: "Expected non-empty string" },
        ],
      },
    });
  });

  it("omits validationIssues for unknown error formats and strips <private> on both error and success", async () => {
    const { savePosts, handlers, waitForSave } = await harness({ ingest: true });
    await handlers["tools/result"](
      { name: "read", agent },
      { isError: true, content: [{ type: "text", text: "Permission denied <private>top-secret</private>" }] },
    );
    await handlers["tools/result"](
      { name: "read", agent },
      { isError: false, content: [{ type: "text", text: "ok <private>hidden</private>" }] },
    );
    await waitForSave(2);
    expect(savePosts[0].body.text).toBe("[read] Permission denied");
    expect(savePosts[0].body.metadata).toEqual({ platformSource: "dsh", is_error: true });
    expect(savePosts[1].body.text).toBe("[read] ok");
    expect(savePosts[1].body.metadata).toEqual({ platformSource: "dsh" });
  });

  it("caps oversized error text at 100k, skips empty or unfiltered tools, and does not dedupe identical failures in plugin", async () => {
    const { savePosts, handlers, waitForSave } = await harness({ ingest: true, names: ["read"] });
    await handlers["tools/result"]({ name: "write", agent }, { isError: true, content: [{ type: "text", text: "ignored tool" }] });
    await handlers["tools/result"]({ name: "read", agent }, { isError: true, content: [{ type: "text", text: "<private>only-private</private>" }] });
    await handlers["tools/result"]({ name: "read", agent }, { isError: true, content: [{ type: "text", text: "e".repeat(120_000) }] });
    await handlers["tools/result"]({ name: "read", agent }, { isError: true, content: [{ type: "text", text: "same error" }] });
    await handlers["tools/result"]({ name: "read", agent }, { isError: true, content: [{ type: "text", text: "same error" }] });
    await waitForSave(3);
    expect(savePosts).toHaveLength(3);
    expect(savePosts[0].body.text).toBe(`[read] ${"e".repeat(100_000)}`);
    expect(savePosts[1].body.text).toBe("[read] same error");
    expect(savePosts[2].body.text).toBe("[read] same error");
  });
});
