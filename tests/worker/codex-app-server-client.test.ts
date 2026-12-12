import { dirname as removalParent } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { describe, expect, it, spyOn } from 'bun:test';
import { getSupervisor } from '../../src/supervisor/index.js';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import {
  buildCodexAppServerArgs,
  buildCodexAppServerEnv,
  buildCodexAppServerThreadConfig,
  CodexAppServerClient,
  CODEX_ISOLATION_UNATTESTED_CODE,
  CODEX_NO_AGENT_MESSAGE_CODE,
  CODEX_SETUP_REQUIRED_CODE,
} from '../../src/services/worker/CodexAppServerClient.js';
import { CodexProvider } from '../../src/services/worker/CodexProvider.js';
import { CodexAppServerPool } from '../../src/services/worker/CodexAppServerPool.js';
import { logger } from '../../src/utils/logger.js';
import { accumulateObserverUsage } from '../../src/services/worker/observer-usage.js';
import { shouldRecycleConversation } from '../../src/shared/observer-recycle.js';
import type { ActiveSession } from '../../src/services/worker-types.js';

const FAKE_CODEX_CONFIG_FILE = 'fake-config.json';
const itPosix = process.platform === 'win32' ? it.skip : it;

interface FakeCodex {
  authHome: string;
  executable: string;
  root: string;
  trace: string;
}

interface FakeCodexOptions {
  usage?: Record<string, number>;
  authHomeName?: string;
  networkUrl?: string;
  terminalItemType?: string;
  instructionSources?: string[];
  mode?: 'normal' | 'terminal-response' | 'slow-first-turn' | 'reject-first-init' | 'usage-limit' | 'retried-error'
    | 'empty-first-turn' | 'empty-always' | 'missing-message' | 'slow-exit' | 'finish-during-interrupt' | 'silent-init' | 'hold-first-turn';
}

function createFakeCodex(options: FakeCodexOptions = {}): FakeCodex {
  const instructionSources = options.instructionSources ?? [];
  const mode = options.mode ?? 'normal';
  const root = mkdtempSync(join(tmpdir(), 'memindex-fake-codex-'));
  const executable = join(root, 'codex');
  const trace = join(root, 'trace.jsonl');
  const authHome = join(root, options.authHomeName ?? 'native-codex-home');
  mkdirSync(authHome, { mode: 0o700 });
  writeFileSync(join(authHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: {} }), { mode: 0o600 });
  const configFile = join(root, FAKE_CODEX_CONFIG_FILE);
  writeFileSync(configFile, JSON.stringify({ mode }));
  const source = [
    '#!/usr/bin/env bun',
    "import { appendFileSync, statSync, existsSync, readFileSync } from 'node:fs';",
    `const trace = ${JSON.stringify(trace)};`,
    `const instructionSources = ${JSON.stringify(instructionSources)};`,
    `const mode = JSON.parse(readFileSync(${JSON.stringify(configFile)}, "utf8")).mode;`,
    `const networkUrl = ${JSON.stringify(options.networkUrl)};`,
    `const usage = ${JSON.stringify(options.usage)};`,
    `const terminalItemType = ${JSON.stringify(options.terminalItemType)};`,
    "const rejectInit = mode === 'reject-first-init' && !existsSync(trace);",
    "const record = value => appendFileSync(trace, JSON.stringify(value) + '\\n');",
    "record({ method: 'process/start', args: process.argv.slice(2), codexHome: process.env.CODEX_HOME, pid: process.pid });",
    "if (mode === 'slow-exit') process.on('SIGTERM', () => setTimeout(() => process.exit(0), 250));",
    "const send = value => process.stdout.write(JSON.stringify(value) + '\\n');",
    'let buffer = "";',
    'let turn = 0;',
    'let releaseFirstTurn;',
    "process.on('SIGUSR1', () => releaseFirstTurn?.());",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', chunk => {",
    '  buffer += chunk;',
    "  let newline; while ((newline = buffer.indexOf('\\n')) !== -1) {",
    '    const line = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1);',
    '    if (!line) continue;',
    '    const message = JSON.parse(line);',
    '    record(message);',
    "    if (message.method === 'initialized') continue;",
    "    if (message.method === 'initialize') {",
    "      if (mode === 'silent-init') continue;",
    "      void (async () => {",
    "        if (networkUrl) {",
    "          try {",
    "            const response = await fetch(networkUrl, { signal: AbortSignal.timeout(3000) });",
    "            record({ method: 'network/check', body: await response.text(), apiKeyPresent: !!process.env.OPENAI_API_KEY });",
    "            if (!response.ok) throw new Error('owned network request failed');",
    "          } catch (error) { send({ id: message.id, error: { code: -32603, message: String(error) } }); return; }",
    "        }",
    "        send(rejectInit ? { id: message.id, error: { code: -32600, message: 'initialize rejected' } } : { id: message.id, result: { userAgent: 'fake-codex' } });",
    "      })();",
    "    }",
    "    else if (message.method === 'config/read') send({ id: message.id, result: { config: { mcp_servers: { inherited: { command: 'false' } } }, layers: [] } });",
    "    else if (message.method === 'thread/start') {",
    "      const mode = statSync(message.params.cwd).mode & 0o777;",
    "      record({ method: 'workspace/attestation', mode });",
    "      send({ id: message.id, result: { thread: { id: 'thread-' + (turn + 1) }, instructionSources } });",
    '    }',
    "    else if (message.method === 'mcpServerStatus/list') send({ id: message.id, result: { data: [{ name: 'inherited', serverInfo: null, tools: {} }], nextCursor: null } });",
    "    else if (message.method === 'turn/start') {",
    '      turn += 1;',
    "      const turnId = 'turn-' + turn;",
    "      const terminalItems = terminalItemType ? [{ type: terminalItemType }] : [];",
    "      const content = JSON.stringify({ content: mode === 'empty-always' || (mode === 'empty-first-turn' && turn === 1) ? '   ' : '<observation><type>discovery</type><title>Turn ' + turn + '</title><narrative>Captured.</narrative></observation>' });",
    "      const finish = () => {",
    "        send({ method: 'thread/tokenUsage/updated', params: { threadId: message.params.threadId, tokenUsage: { total: usage ?? { inputTokens: 10, cachedInputTokens: 2, outputTokens: 3, reasoningOutputTokens: 1, totalTokens: 13 } } } });",
    "        if (mode !== 'missing-message') send({ method: 'item/completed', params: { threadId: message.params.threadId, turnId, item: { type: 'agentMessage', phase: 'final_answer', text: content } } });",
    "        send({ method: 'turn/completed', params: { threadId: message.params.threadId, turn: { id: turnId, status: 'completed', items: terminalItems } } });",
    '      };',
    "      const turnError = { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded', additionalDetails: null };",
    "      if (mode === 'usage-limit') {",
    "        send({ id: message.id, result: { turn: { id: turnId, status: 'inProgress' } } });",
    "        send({ method: 'error', params: { threadId: message.params.threadId, turnId, willRetry: false, error: turnError } });",
    "        send({ method: 'turn/completed', params: { threadId: message.params.threadId, turn: { id: turnId, status: 'failed', items: [], error: turnError } } });",
    "      } else if (mode === 'retried-error') {",
    "        send({ id: message.id, result: { turn: { id: turnId, status: 'inProgress' } } });",
    "        send({ method: 'error', params: { threadId: message.params.threadId, turnId, willRetry: true, error: { message: 'stream disconnected', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: null } } });",
    "        finish();",
    "      } else if (mode === 'terminal-response') {",
    "        send({ id: message.id, result: { turn: { id: turnId, status: 'completed', items: [...terminalItems, { type: 'agentMessage', phase: 'final_answer', text: content }] } } });",
    '      } else {',
    '        send({ id: message.id, result: { turn: { id: turnId, status: \'inProgress\' } } });',
    "        if ((mode === 'finish-during-interrupt' || mode === 'hold-first-turn') && turn === 1) releaseFirstTurn = finish; else if (mode === 'slow-first-turn' && turn === 1) setTimeout(finish, 250); else finish();",
    '      }',
    '    }',
    "    else if (message.method === 'thread/unsubscribe') send({ id: message.id, result: {} });",
    "    else if (message.method === 'turn/interrupt') {",
    "      if (mode === 'finish-during-interrupt') { releaseFirstTurn?.(); setTimeout(() => send({ id: message.id, result: {} }), 30); }",
    "      else send({ id: message.id, result: {} });",
    "    }",
    "    else if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: 'unsupported' } });",
    '  }',
    '});',
  ].join('\n');
  writeFileSync(executable, source, { mode: 0o700 });
  chmodSync(executable, 0o700);
  return { authHome, executable, root, trace };
}

function readTrace(path: string): Array<Record<string, any>> {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
}

itPosix('leaves model and effort selection to Codex when no override is configured', async () => {
  const fake = createFakeCodex();
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  try {
    await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize the supplied text.', timeoutMs: 5000 });
    const ownerPath = join((client as any).privateRoot, 'owner.json');
    expect(existsSync(ownerPath)).toBe(true);
    expect(JSON.parse(readFileSync(ownerPath, 'utf8'))).toMatchObject({ version: 1, pid: process.pid });
    const messages = readTrace(fake.trace).filter(entry => ['thread/start', 'turn/start'].includes(entry.method as string));
    expect(messages).toHaveLength(2);
    for (const entry of messages) {
      expect(entry.params).not.toHaveProperty('model');
      expect(entry.params).not.toHaveProperty('effort');
    }
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

for (const source of ['option', 'environment'] as const) {
  for (const kind of ['relative', 'literal whitespace'] as const) {
    itPosix(`uses the selected ${kind} auth profile from the ${source}`, async () => {
      const fake = createFakeCodex({ authHomeName: kind === 'literal whitespace' ? 'native-codex-home ' : undefined });
      const configuredHome = kind === 'relative' ? relative(process.cwd(), fake.authHome) : fake.authHome;
      const previousHome = process.env.CODEX_HOME;
      if (kind === 'literal whitespace') {
        // Both names exist: trimming silently chooses a different account,
        // rather than merely reporting that the selected login is missing.
        mkdirSync(fake.authHome.trim(), { mode: 0o700 });
        writeFileSync(join(fake.authHome.trim(), 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'neighbor' } }), { mode: 0o600 });
      }
      if (source === 'environment') process.env.CODEX_HOME = configuredHome;
      const client = new CodexAppServerClient(source === 'option' ? { nativeCodexHome: configuredHome } : {});
      try {
        const result = await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
          prompt: 'Summarize using the selected profile.', timeoutMs: 5000 });
        expect(result.content).toContain('<title>Turn 1</title>');
        const started = readTrace(fake.trace).find(entry => entry.method === 'process/start');
        expect(started).toBeDefined();
        expect(realpathSync(join(started!.codexHome, 'auth.json'))).toBe(realpathSync(join(fake.authHome, 'auth.json')));
        expect(readTrace(fake.trace).filter(entry => entry.method === 'turn/start')).toHaveLength(1);
      } finally {
        await client.close();
        if (previousHome === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = previousHome;
        removeTree(fake.root, tmpdir());
      }
    });
  }
}

it('rejects API-key login before launching a model process', async () => {
  const fake = createFakeCodex();
  writeFileSync(join(fake.authHome, 'auth.json'), JSON.stringify({ auth_mode: 'apikey' }), { mode: 0o600 });
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  try {
    await expect(client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize.', timeoutMs: 5000 })).rejects.toThrow('not an API key');
    expect(readTrace(fake.trace)).toHaveLength(0);
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

for (const mode of [undefined, null, 'chatgpt', 'chatgptAuthTokens']) {
  itPosix(`accepts native ChatGPT login with auth_mode=${String(mode)} without rewriting it`, async () => {
    const fake = createFakeCodex();
    const authFile = join(fake.authHome, 'auth.json');
    // Native AuthDotJson and pro_account_with_no_api_key_uses_chatgpt_auth:
    // mode is optional; the selected CLI owns validation and token refresh.
    writeFileSync(authFile, JSON.stringify({ auth_mode: mode, OPENAI_API_KEY: null,
      tokens: { id_token: 'owned-test-id-token', access_token: 'owned-test-access-token', refresh_token: 'owned-test-refresh-token' },
      last_refresh: '2026-11-10T00:00:00Z' }), { mode: 0o600 });
    const original = readFileSync(authFile);
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    try {
      const result = await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
        prompt: 'Summarize the supplied text.', timeoutMs: 5000 });
      expect(result.content).toContain('<title>Turn 1</title>');
      const trace = readTrace(fake.trace);
      expect(trace.filter(entry => entry.method === 'turn/start')).toHaveLength(1);
      const started = trace.find(entry => entry.method === 'process/start')!;
      expect(realpathSync(join(started.codexHome, 'auth.json'))).toBe(realpathSync(authFile));
      await client.close();
      expect(existsSync(started.codexHome)).toBe(false);
      expect(readFileSync(authFile)).toEqual(original);
    } finally {
      await client.close(); removeTree(fake.root, tmpdir());
    }
  });
}

for (const otherAuth of [
  { OPENAI_API_KEY: 'owned-api-key' }, { OPENAI_API_KEY: '' },
  { personal_access_token: 'owned-pat' }, { bedrock_api_key: { api_key: 'owned-bedrock-key' } },
  { bedrock_access_keys: { access_key_id: 'owned-id', secret_access_key: 'owned-secret' } },
  { auth_mode: 'apikey' }, { auth_mode: 'agentIdentity' }, { auth_mode: '' }, { tokens: null },
]) {
  it(`rejects non-ChatGPT or missing legacy credentials before spawn: ${Object.keys(otherAuth).join(',')}/${String(otherAuth.auth_mode ?? '')}`, async () => {
    const fake = createFakeCodex();
    writeFileSync(join(fake.authHome, 'auth.json'), JSON.stringify({ tokens: { access_token: 'owned-chatgpt-token' }, ...otherAuth }), { mode: 0o600 });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    try {
      const error = await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
        prompt: 'Summarize.', timeoutMs: 5000 }).then(() => null, error => error);
      expect(error).toHaveProperty('code', CODEX_SETUP_REQUIRED_CODE);
      expect(readTrace(fake.trace)).toHaveLength(0);
    } finally {
      await client.close(); removeTree(fake.root, tmpdir());
    }
  });
}

itPosix('keeps usage-limit details from app-server error notifications', async () => {
  const fake = createFakeCodex({ mode: 'usage-limit' });
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  try {
    const error = await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize.', timeoutMs: 5000 }).then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Codex app-server reported an error: You have hit your usage limit.');
    expect(error).toHaveProperty('codexErrorInfo', 'usageLimitExceeded');
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

itPosix('waits for the final turn state when Codex retries an error itself', async () => {
  const fake = createFakeCodex({ mode: 'retried-error' });
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  try {
    const result = await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize.', timeoutMs: 5000 });
    expect(result.content).toContain('<title>Turn 1</title>');
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

itPosix('passes an empty structured reply on in one turn and logs counts, never the text', async () => {
  const fake = createFakeCodex({ mode: 'empty-always' });
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  const provider = new CodexProvider(null as any, null as any) as any;
  provider.appServer = new CodexAppServerPool(1, () => client);
  const warn = spyOn(logger, 'warn');
  try {
    const result = await provider.query([{ role: 'user', content: 'Remember this.' }], {
      apiKey: 'codex-subscription', codexPath: fake.executable, model: '', reasoningEffort: null,
    });
    expect(result.content).toBe('');
    expect(readTrace(fake.trace).filter(entry => entry.method === 'turn/start')).toHaveLength(1);
    const logged = warn.mock.calls.find(call => call[1] === 'Codex app-server returned empty structured content');
    expect(JSON.stringify(logged)).toContain('agentMessages=1');
    expect(JSON.stringify(logged)).not.toContain('content\\":');
  } finally {
    warn.mockRestore();
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

itPosix('passes a turn without an agent message on as an empty reply, without a second turn', async () => {
  const fake = createFakeCodex({ mode: 'missing-message' });
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  const provider = new CodexProvider(null as any, null as any) as any;
  provider.appServer = new CodexAppServerPool(1, () => client);
  try {
    const session = { sessionDbId: 9101, claimedMessageIds: [], conversationHistory: [{ role: 'user', content: 'Remember this.' }] };
    const result = await provider.queryObserverTurn(session, {
      apiKey: 'codex-subscription', codexPath: fake.executable, model: '', reasoningEffort: null,
    }, undefined);
    expect(result.content).toBe('');
    expect(readTrace(fake.trace).filter(entry => entry.method === 'turn/start')).toHaveLength(1);
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

itPosix('describes a completed turn without an agent message', async () => {
  const fake = createFakeCodex({ mode: 'missing-message' });
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  try {
    const error = await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize.', timeoutMs: 5000 }).then(() => null, (caught: unknown) => caught);
    expect((error as Error).message).toContain('completedItems=0, terminalItems=0, agentMessages=0, finalTextBytes=0');
    expect(error).toHaveProperty('code', CODEX_NO_AGENT_MESSAGE_CODE);
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

itPosix('syncs the scoped auth copy around every turn (#7044 wiring)', async () => {
  const fake = createFakeCodex();
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  const syncs: Array<{ native: string; scoped: string; mode: string } | null> = [];
  // The copy fallback itself is Windows-only; on POSIX the real hook no-ops,
  // so the wiring is observed through the gate's captured provision state.
  (client as unknown as { syncScopedAuth: () => void }).syncScopedAuth = () => {
    syncs.push((client as unknown as { scopedAuth: { native: string; scoped: string; mode: string } | null }).scopedAuth);
  };
  try {
    await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize the supplied text.', timeoutMs: 5000 });
    // Once before the turn (adopt the user's newer login) and once in the
    // turn's finally (publish the observer's refresh back).
    expect(syncs).toHaveLength(2);
    for (const auth of syncs) {
      expect(auth).not.toBeNull();
      expect(auth!.mode).toBe('symlink');
      expect(auth!.native).toBe(join(fake.authHome, 'auth.json'));
      // The scoped side is the private codex-home copy, not the user's file.
      expect(dirname(auth!.scoped)).not.toBe(fake.authHome);
      expect(auth!.scoped.endsWith(join('codex-home', 'auth.json'))).toBe(true);
    }
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

itPosix('publishes the scoped auth copy before the private home is removed (#7044 teardown)', async () => {
  const fake = createFakeCodex();
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  const syncs: Array<{ native: string; scoped: string; mode: string } | null> = [];
  (client as unknown as { syncScopedAuth: () => void }).syncScopedAuth = () => {
    syncs.push((client as unknown as { scopedAuth: { native: string; scoped: string; mode: string } | null }).scopedAuth);
  };
  try {
    await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize the supplied text.', timeoutMs: 5000 });
    expect(syncs).toHaveLength(2);
    // Tearing the app-server down syncs once more, while the auth paths of
    // the generation being removed are still known.
    await client.recycle();
    expect(syncs).toHaveLength(3);
    expect(syncs[2]).not.toBeNull();
    expect(syncs[2]!.native).toBe(join(fake.authHome, 'auth.json'));
    expect(syncs[2]!.scoped.endsWith(join('codex-home', 'auth.json'))).toBe(true);
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

itPosix('syncs the scoped auth copy again after the child has stopped (#7044 late refresh)', async () => {
  const fake = createFakeCodex();
  const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
  const internals = client as unknown as {
    child: { pid?: number } | null;
    syncScopedAuthPaths: (auth: { scoped: string } | null) => void;
  };
  const late: Array<{ scoped: string | null; childAlive: boolean; homeExists: boolean }> = [];
  try {
    await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize the supplied text.', timeoutMs: 5000 });
    const pid = internals.child!.pid!;
    internals.syncScopedAuthPaths = auth => {
      let childAlive = true;
      try { process.kill(pid, 0); } catch { childAlive = false; }
      late.push({ scoped: auth?.scoped ?? null, childAlive,
        homeExists: auth ? existsSync(dirname(auth.scoped)) : false });
    };
    await client.recycle();
    // The early teardown sync runs while the child may still be alive; the
    // last one must run after it stopped and before the home is removed.
    expect(late).toHaveLength(2);
    const last = late[1]!;
    expect(last.scoped!.endsWith(join('codex-home', 'auth.json'))).toBe(true);
    expect(last.childAlive).toBe(false);
    expect(last.homeExists).toBe(true);
  } finally {
    await client.close();
    removeTree(fake.root, tmpdir());
  }
});

async function waitForTrace(path: string, predicate: (trace: Array<Record<string, any>>) => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate(readTrace(path))) return;
    await Bun.sleep(10);
  }
  throw new Error('Timed out waiting for fake Codex trace');
}

describe('CodexAppServerClient configuration', () => {
  it('starts the persistent stdio app-server transport', () => {
    expect(buildCodexAppServerArgs()).toEqual(['app-server', '--listen', 'stdio://']);
  });

  it('disables inherited MCP servers, tools, hooks, skills, and project instructions', () => {
    const config = buildCodexAppServerThreadConfig(['zeta', 'alpha', 'alpha']);

    expect(config.project_doc_max_bytes).toBe(0);
    expect(config.include_environment_context).toBe(false);
    expect(config.hooks).toEqual({
      PreToolUse: [], PermissionRequest: [], PostToolUse: [], PreCompact: [], PostCompact: [],
      SessionStart: [], UserPromptSubmit: [], SubagentStart: [], SubagentStop: [], Stop: [],
    });
    expect(config.mcp_servers).toEqual({ alpha: { enabled: false }, zeta: { enabled: false } });
    expect(config['features.shell_tool']).toBe(false);
    expect(config['features.unified_exec']).toBe(false);
    expect(config['features.web_search_request']).toBe(false);
    expect(config['skills.include_instructions']).toBe(false);
  });

  it('passes OS paths and proxy routing while excluding unrelated credentials', () => {
    const proxy = Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'].map(key => [key, 'http://owned-proxy:3128']));
    Object.assign(proxy, { NO_PROXY: 'localhost', no_proxy: '127.0.0.1' });
    const env = buildCodexAppServerEnv({
      ...proxy,
      PATH: '/usr/bin', HOME: '/home/tester', CODEX_HOME: '/home/tester/.codex', LANG: 'C.UTF-8',
      OPENROUTER_API_KEY: 'secret', OPENAI_API_KEY: 'secret', ANTHROPIC_API_KEY: 'secret',
      SSH_AUTH_SOCK: '/tmp/agent.sock', CUSTOM_TOKEN: 'secret',
    }, '/tmp/memindex-private-codex');

    expect(env).toEqual({ ...proxy, PATH: '/usr/bin', HOME: '/home/tester', CODEX_HOME: '/tmp/memindex-private-codex', LANG: 'C.UTF-8' });
  });
});

describe('CodexAppServerClient transport', () => {
  for (const casing of ['upper', 'lower']) {
    for (const bypass of [false, true]) {
      itPosix(`retains ${casing}-case proxy routing in the real child (bypass=${bypass})`, async () => {
        const received: string[] = [];
        const origin = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('direct') });
        const originUrl = new URL('/owned-bootstrap', origin.url).href;
        if (!bypass) await origin.stop(true); // This endpoint is reachable only through the owned proxy.
        const proxy = Bun.serve({ hostname: '127.0.0.1', port: 0,
          fetch: request => { received.push(request.url); return new Response('proxied'); },
        });
        const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'OPENAI_API_KEY'];
        const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
        const fake = createFakeCodex({ networkUrl: originUrl });
        const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
        try {
          for (const key of keys) delete process.env[key];
          process.env[casing === 'upper' ? 'HTTP_PROXY' : 'http_proxy'] = proxy.url.href;
          if (bypass) process.env[casing === 'upper' ? 'NO_PROXY' : 'no_proxy'] = '127.0.0.1';
          process.env.OPENAI_API_KEY = 'owned-key-must-not-reach-child';
          const result = await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
            prompt: 'Summarize the supplied text.', timeoutMs: 5000 });
          expect(result.content).toContain('Captured.');
          expect(readTrace(fake.trace).find(entry => entry.method === 'network/check')).toEqual({
            method: 'network/check', body: bypass ? 'direct' : 'proxied', apiKeyPresent: false,
          });
          expect(received).toEqual(bypass ? [] : [originUrl]);
          expect(readTrace(fake.trace).filter(entry => entry.method === 'turn/start')).toHaveLength(1);
        } finally {
          await client.close();
          for (const key of keys) {
            if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
          }
          await proxy.stop(true);
          if (bypass) await origin.stop(true);
          removeTree(fake.root, tmpdir());
        }
      });
    }
  }


  itPosix('reaps a rejected handshake and initializes a fresh supervised child', async () => {
    const fake = createFakeCodex({ mode: 'reject-first-init' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    const register = spyOn(getSupervisor(), 'registerProcess');
    const unregister = spyOn(getSupervisor(), 'unregisterProcess');
    const options = { codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize.', timeoutMs: 5000 };
    try {
      await expect(client.runTurn(options)).rejects.toThrow('initialize rejected');
      expect((client as any).child).toBeNull();
      expect((client as any).privateRoot).toBeNull();
      const firstPid = readTrace(fake.trace).find(entry => entry.method === 'process/start')!.pid;
      expect(() => process.kill(firstPid, 0)).toThrow();
      expect((await client.runTurn(options)).content).toContain('Captured.');
      const starts = readTrace(fake.trace).filter(entry => entry.method === 'process/start');
      expect(starts).toHaveLength(2);
      expect(starts[1].pid).not.toBe(firstPid);
      expect(getSupervisor().getRegistry().getRuntimeProcess(`codex-app-server:${starts[1].pid}`)).toBe((client as any).child);
      expect(readTrace(fake.trace).filter(entry => entry.method === 'initialize')).toHaveLength(2);
      expect(register).toHaveBeenCalledTimes(2);
      await (client as any).invalidate(new Error('late old-child failure'), register.mock.calls[0][2]);
      expect((client as any).child.pid).toBe(starts[1].pid);
      await client.close();
      await Bun.sleep(20);
      for (const start of starts) {
        expect(unregister).toHaveBeenCalledWith(`codex-app-server:${start.pid}`);
        expect(getSupervisor().getRegistry().getAll().some(entry => entry.pid === start.pid)).toBe(false);
        expect(existsSync(start.codexHome)).toBe(false);
      }
    } finally {
      await client.close();
      register.mockRestore();
      unregister.mockRestore();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('does not spawn while the supervisor is shutting down', async () => {
    const fake = createFakeCodex();
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    const guard = spyOn(getSupervisor(), 'assertCanSpawn').mockImplementation(() => {
      throw new Error('Supervisor is shutting down');
    });
    try {
      await expect(client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
        prompt: 'Summarize.', timeoutMs: 5000 })).rejects.toThrow('Supervisor is shutting down');
      expect(guard).toHaveBeenCalledWith('codex');
      expect(readTrace(fake.trace)).toHaveLength(0);
      expect((client as any).privateRoot).toBeNull();
    } finally {
      guard.mockRestore();
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('reuses one process while isolating and validating every turn', async () => {
    const fake = createFakeCodex();
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    try {
      const options = {
        codexPath: fake.executable,
        model: 'test-model',
        reasoningEffort: 'low',
        prompt: 'Return one durable observation.',
        timeoutMs: 5_000,
      };
      const first = await client.runTurn(options);
      const second = await client.runTurn({ ...options, prompt: 'Return the next durable observation.' });
      const trace = readTrace(fake.trace);

      expect(first.content).toContain('<title>Turn 1</title>');
      expect(first).toMatchObject({ inputTokens: 10, outputTokens: 3, tokensUsed: 13 });
      expect(second.content).toContain('<title>Turn 2</title>');
      expect(trace.filter(entry => entry.method === 'process/start')).toHaveLength(1);
      expect(trace.find(entry => entry.method === 'process/start').codexHome).not.toBe(fake.authHome);
      expect(trace.filter(entry => entry.method === 'initialize')).toHaveLength(1);
      expect(trace.filter(entry => entry.method === 'thread/start')).toHaveLength(2);
      expect(trace.filter(entry => entry.method === 'workspace/attestation').every(entry => entry.mode === 0o700)).toBe(true);

      const threadStart = trace.find(entry => entry.method === 'thread/start');
      expect(threadStart.params.ephemeral).toBe(true);
      expect(threadStart.params.sandbox).toBe('read-only');
      expect(threadStart.params.dynamicTools).toEqual([]);
      expect(threadStart.params.config.mcp_servers.inherited.enabled).toBe(false);

      const turnStart = trace.find(entry => entry.method === 'turn/start');
      expect(turnStart.params.effort).toBe('low');
      expect(turnStart.params.outputSchema.required).toEqual(['content']);
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  for (const usage of [
    // The native app-server turn_start.rs fixture: both detail counts are
    // already included in the parent's input/output count (30 + 7 = 37).
    { inputTokens: 30, cachedInputTokens: 11, outputTokens: 7, reasoningOutputTokens: 3, totalTokens: 37 },
    { inputTokens: 60_000, cachedInputTokens: 55_000, outputTokens: 2_000, reasoningOutputTokens: 1_500, totalTokens: 62_000 },
  ]) {
    itPosix(`keeps native token totals inclusive (${usage.totalTokens} tokens)`, async () => {
      const fake = createFakeCodex({ usage });
      const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
      try {
        const result = await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
          prompt: 'Return one observation.', timeoutMs: 5_000 });
        const session = { cumulativeInputTokens: 0, cumulativeOutputTokens: 0 } as ActiveSession;
        accumulateObserverUsage(session, result);
        // A 60k-token prompt is below the existing 100k-token generation
        // boundary, even when nearly all of its input was a cache hit.
        expect({
          tokensUsed: result.tokensUsed,
          cumulativeInputTokens: session.cumulativeInputTokens,
          cumulativeOutputTokens: session.cumulativeOutputTokens,
          retireGeneration: shouldRecycleConversation([], 400_000, result.inputTokens),
        }).toEqual({
          tokensUsed: usage.totalTokens,
          cumulativeInputTokens: usage.inputTokens,
          cumulativeOutputTokens: usage.outputTokens,
          retireGeneration: false,
        });
      } finally {
        await client.close();
        removeTree(fake.root, tmpdir());
      }
    });
  }

  itPosix('rejects any instruction source loaded by Codex', async () => {
    const fake = createFakeCodex({ instructionSources: ['/unexpected/AGENTS.md'] });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    try {
      const error = await client.runTurn({
        codexPath: fake.executable,
        model: 'test-model',
        reasoningEffort: 'low',
        prompt: 'Return one durable observation.',
        timeoutMs: 5_000,
      }).then(() => null, (rejection: unknown) => rejection as Error & { code?: string });
      expect(error?.message).toMatch(/unexpected instruction sources/);
      expect(error?.code).toBe(CODEX_ISOLATION_UNATTESTED_CODE);
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('accepts a terminal turn returned directly by turn/start', async () => {
    const fake = createFakeCodex({ mode: 'terminal-response' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    try {
      const result = await client.runTurn({
        codexPath: fake.executable,
        model: 'test-model',
        reasoningEffort: 'low',
        prompt: 'Return one durable observation.',
        timeoutMs: 5_000,
      });
      expect(result.content).toContain('<title>Turn 1</title>');
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('drops an aborted queued turn without restarting the shared process', async () => {
    const fake = createFakeCodex({ mode: 'slow-first-turn' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    const options = {
      codexPath: fake.executable,
      model: 'test-model',
      reasoningEffort: 'low',
      prompt: 'Return one durable observation.',
      timeoutMs: 5_000,
    } as const;
    try {
      const first = client.runTurn(options);
      await waitForTrace(fake.trace, trace => trace.some(entry => entry.method === 'turn/start'));
      const controller = new AbortController();
      const queued = client.runTurn({ ...options, signal: controller.signal });
      controller.abort();
      await expect(queued).rejects.toThrow(/aborted while queued/);
      await first;
      await client.runTurn(options);
      expect(readTrace(fake.trace).filter(entry => entry.method === 'process/start')).toHaveLength(1);
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('rechecks caller admission after the queue wait and before turn/start', async () => {
    const fake = createFakeCodex({ mode: 'slow-first-turn' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    const options = { codexPath: fake.executable, model: 'test-model', reasoningEffort: 'none',
      prompt: 'Return one durable observation.', timeoutMs: 5_000 };
    let admitted = true;
    try {
      const first = client.runTurn(options);
      await waitForTrace(fake.trace, trace => trace.some(entry => entry.method === 'turn/start'));
      const queued = client.runTurn({ ...options, beforeSend: () => {
        if (!admitted) throw new Error('quota paused while queued');
      } });
      admitted = false;
      await first;
      await expect(queued).rejects.toThrow('quota paused while queued');
      expect(readTrace(fake.trace).filter(entry => entry.method === 'turn/start')).toHaveLength(1);
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('ignores stale close events after a binary replacement', async () => {
    const fake = createFakeCodex();
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    const options = {
      codexPath: fake.executable,
      model: 'test-model',
      reasoningEffort: 'low',
      prompt: 'Return one durable observation.',
      timeoutMs: 5_000,
    } as const;
    try {
      await client.runTurn(options);
      writeFileSync(fake.executable, `${readFileSync(fake.executable, 'utf8')}\n`);
      await client.runTurn(options);
      await Bun.sleep(100);
      await client.runTurn(options);
      expect(readTrace(fake.trace).filter(entry => entry.method === 'process/start')).toHaveLength(2);
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('keeps the private runtime until persistent child teardown finishes', async () => {
    const fake = createFakeCodex({ mode: 'slow-exit' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    let teardown: Promise<void> | undefined;
    try {
      await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
        prompt: 'Return one durable observation.', timeoutMs: 5_000 });
      const root = (client as any).privateRoot as string;
      teardown = (client as any).invalidate(new Error('test transport failure'));
      expect(existsSync(root)).toBe(true);
      await teardown;
      expect(existsSync(root)).toBe(false);
    } finally {
      await teardown;
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('close joins persistent child teardown already in progress', async () => {
    const fake = createFakeCodex({ mode: 'slow-exit' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    let teardown: Promise<void> | undefined;
    try {
      await client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
        prompt: 'Return one durable observation.', timeoutMs: 5_000 });
      const root = (client as any).privateRoot as string;
      const child = (client as any).child;
      teardown = (client as any).invalidate(new Error('test transport failure'), child);
      let closed = false;
      const closing = client.close().then(() => { closed = true; });
      await new Promise(resolve => setImmediate(resolve));
      expect(closed).toBe(false);
      await closing;
      expect(existsSync(root)).toBe(false);
      expect(() => process.kill(child.pid, 0)).toThrow();
    } finally {
      await teardown;
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('waits for the persistent child to stop on close', async () => {
    const fake = createFakeCodex();
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    try {
      await client.runTurn({
        codexPath: fake.executable,
        model: 'test-model',
        reasoningEffort: 'low',
        prompt: 'Return one durable observation.',
        timeoutMs: 5_000,
      });
      const pid = Number(readTrace(fake.trace).find(entry => entry.method === 'process/start')?.pid);
      expect(pid).toBeGreaterThan(0);
      await client.close();
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });

  itPosix('does not abort a replacement turn when a timed-out handshake signal fires later', async () => {
    const fake = createFakeCodex({ mode: 'silent-init' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    const oldController = new AbortController();
    const options = { codexPath: fake.executable, model: '', reasoningEffort: null,
      prompt: 'Summarize.', timeoutMs: 5000 };
    try {
      await expect(client.runTurn({ ...options, timeoutMs: 1000, signal: oldController.signal }))
        .rejects.toThrow('initialize timed out');
      expect(readTrace(fake.trace).some(entry => entry.method === 'initialize')).toBe(true);

      const configPath = join(fake.root, FAKE_CODEX_CONFIG_FILE);
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      writeFileSync(configPath, JSON.stringify({ ...config, mode: 'hold-first-turn' }));
      const replacement = client.runTurn(options)
        .then(value => ({ value, error: null }), error => ({ value: null, error }));
      await waitForTrace(fake.trace, trace => trace.some(entry => entry.method === 'turn/start'));
      const starts = readTrace(fake.trace).filter(entry => entry.method === 'process/start');
      expect(starts).toHaveLength(2);

      oldController.abort();
      // Release the real replacement child. The baseline may already have
      // killed it through the stale handshake's retained abort callback.
      try { process.kill(starts[1].pid, 'SIGUSR1'); } catch { /* baseline child exited */ }
      const result = await replacement;
      expect(result.error).toBeNull();
      expect(result.value?.content).toContain('<title>Turn 1</title>');
      await client.runTurn(options);
      expect(readTrace(fake.trace).filter(entry => entry.method === 'process/start')).toHaveLength(2);
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  }, 15_000);

  itPosix('rejects queued and future turns without restarting after close', async () => {
    const fake = createFakeCodex({ mode: 'slow-first-turn' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    const options = {
      codexPath: fake.executable,
      model: 'test-model',
      reasoningEffort: 'none',
      prompt: 'Return one durable observation.',
      timeoutMs: 5_000,
    } as const;
    try {
      const active = client.runTurn(options);
      await waitForTrace(fake.trace, trace => trace.some(entry => entry.method === 'turn/start'));
      const queued = client.runTurn(options);
      const settled = Promise.allSettled([active, queued]);

      await client.close();
      const [activeResult, queuedResult] = await settled;

      expect(activeResult.status).toBe('rejected');
      expect(queuedResult.status).toBe('rejected');
      if (queuedResult.status === 'rejected') {
        expect(String(queuedResult.reason)).toMatch(/client closed/);
      }
      await expect(client.runTurn(options)).rejects.toThrow(/client closed/);
      expect(readTrace(fake.trace).filter(entry => entry.method === 'process/start')).toHaveLength(1);
    } finally {
      await client.close();
      removeTree(fake.root, tmpdir());
    }
  });
});


describe('app-server transport boundaries', () => {
  it('recycles a stopped app-server before starting the next turn', async () => {
    const client = new CodexAppServerClient() as any;
    const child = { killed: true, exitCode: null, stdin: { writable: false } };
    client.child = child;
    client.codexPath = 'fixture-codex';
    client.binaryFingerprint = 'fixture-codex';
    const invalidate = spyOn(client, 'invalidate').mockImplementation(() => { client.child = null; return Promise.resolve(); });
    const start = spyOn(client, 'start').mockImplementation(() => Promise.resolve());
    try {
      await client.ensureStarted('fixture-codex', 100);
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
    } finally { invalidate.mockRestore(); start.mockRestore(); }
  });

  it('removes the request abort listener when its timer expires', async () => {
    const client = new CodexAppServerClient() as any;
    client.child = { killed: false, stdin: { writable: true, write() {} } };
    const invalidate = spyOn(client, 'invalidate').mockImplementation(() => Promise.resolve());
    const controller = new AbortController();
    const remove = spyOn(controller.signal, 'removeEventListener');
    try {
      await expect(client.request('test/timeout', {}, 1, controller.signal)).rejects.toThrow('timed out');
      expect(remove).toHaveBeenCalledTimes(1);
    } finally { invalidate.mockRestore(); remove.mockRestore(); }
  });

  it('handles asynchronous stdin write failures through invalidation', () => {
    const client = new CodexAppServerClient() as any;
    const failure = new Error('broken input pipe');
    client.child = { stdin: { writable: true, write(_line: string, done?: (error: Error) => void) { done?.(failure); } } };
    const invalidate = spyOn(client, 'invalidate').mockImplementation(() => Promise.resolve());
    try {
      client.writeMessage({ method: 'test' });
      expect(invalidate).toHaveBeenCalledWith(failure, client.child);
    } finally { invalidate.mockRestore(); }
  });

  it('applies the protocol size bound per line, including unfinished lines', () => {
    const client = new CodexAppServerClient() as any;
    const child = {};
    client.child = child;
    const invalidate = spyOn(client, 'invalidate').mockImplementation(() => Promise.resolve());
    const handle = spyOn(client, 'handleMessage').mockImplementation(() => {});
    const line = JSON.stringify({ padding: 'x'.repeat(4 * 1024 * 1024) });
    try {
      client.onStdout(child, `${line}\n${line}\n`);
      expect(handle).toHaveBeenCalledTimes(2);
      expect(invalidate).not.toHaveBeenCalled();
      client.onStdout(child, 'x'.repeat(8 * 1024 * 1024 + 1));
      expect(invalidate).toHaveBeenCalledTimes(1);
    } finally { invalidate.mockRestore(); handle.mockRestore(); }
  });
});

for (const stop of ['abort', 'timeout'] as const) {
  itPosix(`rejects after ${stop} even when completion arrives during the interrupt acknowledgement`, async () => {
    const fake = createFakeCodex({ mode: 'finish-during-interrupt' });
    const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
    const controller = new AbortController();
    try {
      const turn = client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
        prompt: 'Summarize.', timeoutMs: 1000, signal: controller.signal })
        .then(value => ({ value, error: null }), error => ({ value: null, error }));
      if (stop === 'abort') {
        // Abort only once the client holds the turn id. Before that it cannot send turn/interrupt
        // and stops the app-server instead, which is a different path from the one tested here.
        const deadline = Date.now() + 5000;
        while (!(client as any).activeTurn?.turnId) {
          if (Date.now() > deadline) throw new Error('fake turn did not start');
          await Bun.sleep(10);
        }
        controller.abort();
      }
      const result = await turn;
      expect(result.error).toBeInstanceOf(Error);
      expect(result.error.message).toContain(stop === 'abort' ? 'aborted' : 'timed out');
      expect(result.value).toBeNull();
      expect(readTrace(fake.trace).filter(entry => entry.method === 'turn/interrupt')).toHaveLength(1);
    } finally {
      await client.close();
      removeTree(fake.root, removalParent(fake.root));
    }
  });
}

for (const mode of ['normal', 'terminal-response'] as const) {
  for (const terminalItemType of ['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch']) {
    itPosix(`rejects forbidden terminal items without another turn (${mode}, ${terminalItemType})`, async () => {
      const fake = createFakeCodex({ mode, terminalItemType });
      const client = new CodexAppServerClient({ nativeCodexHome: fake.authHome });
      try {
        await expect(client.runTurn({ codexPath: fake.executable, model: '', reasoningEffort: null,
          prompt: 'Summarize the supplied text.', timeoutMs: 5000 }))
          .rejects.toThrow(`forbidden ${terminalItemType} capability`);
        const trace = readTrace(fake.trace);
        expect(trace.filter(entry => entry.method === 'turn/start')).toHaveLength(1);
        // The completed turn needs no interrupt, and rejection never retries it.
        expect(trace.filter(entry => entry.method === 'turn/interrupt')).toHaveLength(0);
      } finally {
        await client.close();
        removeTree(fake.root, removalParent(fake.root));
      }
    });
  }
}
