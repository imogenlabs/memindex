import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

// A controlled outage through the real hook commands: each hook runs as its
// own process, the way Claude Code runs it, against a stand-in for the hosted
// server that is genuinely stopped and started.

const REPO = resolve(import.meta.dir, '../..');
const ENTRY = join(REPO, 'src/services/worker-service.ts');

let root: string;
let dataDir: string;
let port = 0;
let server: ReturnType<typeof Bun.serve> | null = null;
const received: Array<{ path: string; body: any }> = [];

function startServer(): void {
  server = Bun.serve({
    port,
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      const body = req.method === 'POST' ? await req.json().catch(() => null) : null;
      received.push({ path, body });
      if (path === '/v1/sessions/start') {
        return Response.json({ session: { id: 'srv-1', projectId: 'proj-1', teamId: 't', externalSessionId: null, contentSessionId: null } }, { status: 201 });
      }
      if (path === '/v1/context') return Response.json({ context: '', observations: [] });
      return Response.json({ event: { id: `e${received.length}`, projectId: 'proj-1', serverSessionId: null } }, { status: 201 });
    },
  });
  port = server.port;
}

function stopServer(): void {
  server?.stop(true);
  server = null;
}

// Async on purpose: a synchronous spawn would block this process, and with it
// the stand-in server the hook is trying to reach.
async function runHook(event: string, input: Record<string, unknown>): Promise<{ stdout: string; exitCode: number }> {
  const child = Bun.spawn([process.execPath, ENTRY, 'hook', 'claude-code', event], {
    cwd: REPO,
    stdin: new TextEncoder().encode(JSON.stringify(input)),
    stdout: 'pipe',
    stderr: 'ignore',
    env: {
      ...process.env,
      HOME: root,
      MEMINDEX_DATA_DIR: dataDir,
      MEMINDEX_TEST_FORBIDDEN_DATA_DIR: join(process.env.HOME ?? '/nonexistent', '.memindex'),
    },
    timeout: 60_000,
  });
  const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { stdout, exitCode };
}

function heldFiles(): string[] {
  const root = join(dataDir, 'state', 'server-outbox');
  try {
    return readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())
      .flatMap(folder => readdirSync(join(root, folder.name)))
      .filter(n => n.endsWith('.json') && n !== 'outage.json');
  } catch {
    return [];
  }
}

const SESSION = 'outage-drill-session';
const toolUse = (n: number) => ({
  session_id: SESSION,
  cwd: REPO,
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  tool_input: { command: `echo capture-${n}` },
  tool_response: { stdout: `capture-${n}` },
  tool_use_id: `toolu_drill_${n}`,
});

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'memindex-outage-'));
  dataDir = join(root, '.memindex');
  mkdirSync(dataDir, { recursive: true });
  startServer();
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
    MEMINDEX_RUNTIME: 'server',
    MEMINDEX_SERVER_URL: `http://127.0.0.1:${port}`,
    MEMINDEX_SERVER_API_KEY: 'drill-key',
    MEMINDEX_SERVER_PROJECT_ID: 'proj-1',
    MEMINDEX_SEMANTIC_INJECT: 'false',
  }));
  stopServer();
});

afterAll(() => {
  stopServer();
  rmSync(root, { recursive: true, force: true });
});

describe('hosted server outage, through the real hooks', () => {
  it('keeps captures while the server is down, tells the user, and delivers them when it is back', async () => {
    const prompt = await runHook('session-init', { session_id: SESSION, cwd: REPO, hook_event_name: 'UserPromptSubmit', prompt: 'please fix the login page' });
    expect(prompt.exitCode).toBe(0);
    expect(prompt.stdout).toContain("can't reach your hosted memory server");

    expect((await runHook('observation', toolUse(1))).exitCode).toBe(0);
    expect((await runHook('observation', toolUse(2))).exitCode).toBe(0);
    expect(heldFiles()).toHaveLength(3);
    expect(received).toHaveLength(0);

    startServer();
    expect((await runHook('observation', toolUse(3))).exitCode).toBe(0);

    expect(heldFiles()).toHaveLength(0);
    const events = received.filter(r => r.path === '/v1/events').map(r => r.body.payload.tool_input.command).sort();
    expect(events).toEqual(['echo capture-1', 'echo capture-2', 'echo capture-3']);
    const prompts = received.filter(r => r.path === '/v1/sessions/start').map(r => r.body.metadata?.prompt);
    expect(prompts).toEqual(['please fix the login page']);
  }, 180_000);
});
