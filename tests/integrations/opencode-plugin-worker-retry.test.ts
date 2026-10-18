import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkerSecret, WORKER_SECRET_HEADER } from "../../src/shared/worker-auth.js";
import { removeTree } from "../../src/shared/safe-remove.js";
import MemIndexPlugin from "../../src/integrations/opencode-plugin/index";
import * as pluginEntry from "../../src/integrations/opencode-plugin/index";
import { REFUSED_RETRY_DELAYS_MS, retryWhileRefused } from "../../src/integrations/opencode-plugin/worker-retry";

let dataDir: string;
let previousDataDir: string | undefined;
beforeEach(() => {
  previousDataDir = process.env.MEMINDEX_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), "opencode-worker-retry-"));
  process.env.MEMINDEX_DATA_DIR = dataDir;
});
afterEach(() => {
  if (previousDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
  else process.env.MEMINDEX_DATA_DIR = previousDataDir;
  removeTree(dataDir, tmpdir());
});

// #4091: OpenCode-only users have nothing that starts the worker before the
// first hooks fire; the MCP server OpenCode launches (#3621) starts it. A
// capture POST refused while it boots is retried in the background.

const pluginCtx = {
  client: {},
  project: { name: "test-project", path: "/tmp/x" },
  directory: "/tmp/x",
  worktree: "/tmp/x",
  serverUrl: new URL("http://127.0.0.1:1234"),
  $: {},
};

function refusal(): Error {
  return Object.assign(new Error("Unable to connect. Is the computer able to access the url?"), {
    code: "ConnectionRefused",
  });
}

describe("retryWhileRefused", () => {
  it("stops at the first attempt that reaches the worker", async () => {
    let attempts = 0;
    await retryWhileRefused(async () => ++attempts < 3, [1, 1, 1, 1, 1]);
    expect(attempts).toBe(3);
  });

  it("gives up after its delays", async () => {
    let attempts = 0;
    await retryWhileRefused(async () => {
      attempts++;
      return true;
    }, [1, 1, 1]);
    expect(attempts).toBe(3);
  });

  it("spends about ten seconds in all", () => {
    const total = REFUSED_RETRY_DELAYS_MS.reduce((sum, delayMs) => sum + delayMs, 0);
    expect(total).toBeGreaterThanOrEqual(8_000);
    expect(total).toBeLessThanOrEqual(12_000);
  });
});

describe("OpenCode capture while the worker starts (#4091)", () => {
  it("retries the first capture before a secret exists and authenticates once the worker answers", async () => {
    const originalFetch = globalThis.fetch;
    const delivered: string[] = [];
    let workerUp = false;
    expect(existsSync(join(dataDir, 'worker-secret'))).toBe(false);
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get(WORKER_SECRET_HEADER)).toBe(readWorkerSecret(dataDir));
      if (!workerUp) throw refusal();
      delivered.push(new URL(String(url)).pathname);
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    try {
      const plugin = await MemIndexPlugin.server(pluginCtx);
      const startedAt = Date.now();
      await plugin["tool.execute.after"](
        { tool: "read", sessionID: "ses_booting", callID: "c1", args: { path: "/a" } },
        { title: "Read", output: "file contents", metadata: {} },
      );
      expect(Date.now() - startedAt).toBeLessThan(REFUSED_RETRY_DELAYS_MS[0]);
      expect(delivered).toEqual([]);

      workerUp = true;
      await new Promise((resolve) => setTimeout(resolve, REFUSED_RETRY_DELAYS_MS[0] + 200));
      expect(delivered).toEqual(["/api/sessions/observations"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("keeps the entry module's only export the plugin definition", () => {
    expect(Object.keys(pluginEntry)).toEqual(["default"]);
    expect(typeof (MemIndexPlugin as unknown as Record<string, unknown>).server).toBe("function");
    expect(typeof (MemIndexPlugin as unknown as Record<string, unknown>).setup).toBe("function");
  });
});
