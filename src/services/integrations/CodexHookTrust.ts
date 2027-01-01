import { spawn, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { commandExists, resolveCodexCommand } from './CodexCliInstaller.js';
import { buildSpawnSyncInvocation, type SpawnSyncInvocation } from '../../shared/spawn.js';

export interface CodexHook {
  key: string;
  currentHash: string;
  trustStatus: string;
}

export type CodexHookTrustResult =
  | { status: 'checked'; hooks: CodexHook[] }
  | { status: 'missing' | 'unavailable'; reason: string };

interface CodexHookTrustOptions {
  resolveInvocation?: () => SpawnSyncInvocation;
  homeDir?: string;
  timeoutMs?: number;
}

export function needsCodexHookTrust(hook: CodexHook): boolean {
  return hook.trustStatus === 'untrusted' || hook.trustStatus === 'modified';
}

function memindexHooks(result: unknown): CodexHook[] {
  const data = (result as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error('Codex returned an invalid hook list.');
  const hooks = new Map<string, CodexHook>();
  for (const entry of data) {
    if (!Array.isArray(entry?.hooks)) throw new Error('Codex returned an invalid hook list.');
    for (const hook of entry.hooks) {
      if (typeof hook?.key !== 'string' || !/^memindex(?:-hooks)?@/.test(hook.key)) continue;
      if (typeof hook.currentHash !== 'string' || !hook.currentHash || typeof hook.trustStatus !== 'string') {
        throw new Error('Codex returned an incomplete MemIndex hook.');
      }
      const previous = hooks.get(hook.key);
      if (previous && (previous.currentHash !== hook.currentHash || previous.trustStatus !== hook.trustStatus)) {
        throw new Error('Codex returned conflicting MemIndex hook states.');
      }
      hooks.set(hook.key, { key: hook.key, currentHash: hook.currentHash, trustStatus: hook.trustStatus });
    }
  }
  return [...hooks.values()];
}

function appServerInvocation(): SpawnSyncInvocation {
  const command = resolveCodexCommand();
  if (!commandExists(command)) {
    throw Object.assign(new Error('Codex is not installed.'), { code: 'ENOENT' });
  }
  return buildSpawnSyncInvocation(command, ['app-server'], { encoding: 'utf-8' });
}

async function inspectCodexHooks(apply: boolean, options: CodexHookTrustOptions): Promise<CodexHookTrustResult> {
  let child: ReturnType<typeof spawn> | undefined;
  let lines: ReturnType<typeof createInterface> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let stopped: Error | undefined;
  const fail = (error: Error) => {
    stopped = error;
    for (const pending of waiting.values()) pending.reject(error);
    waiting.clear();
  };

  try {
    const homeDir = options.homeDir ?? homedir();
    const invocation = (options.resolveInvocation ?? appServerInvocation)();
    child = spawn(invocation.command, invocation.args, {
      cwd: homeDir,
      windowsHide: true,
      windowsVerbatimArguments: invocation.options.windowsVerbatimArguments,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    child.on('error', fail);
    child.on('exit', (code, signal) => fail(new Error(
      `Codex app-server stopped before the check finished (${signal ?? `exit ${code ?? 'unknown'}`}). Update Codex and try again.`,
    )));
    child.stdin!.on('error', fail);
    timer = setTimeout(() => fail(new Error('Codex app-server did not answer within the time limit.')), options.timeoutMs ?? 20_000);
    lines = createInterface({ input: child.stdout! });
    lines.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      const pending = waiting.get(message?.id);
      if (!pending) return;
      waiting.delete(message.id);
      if (message.error) {
        const reason = message.error.code === -32601
          ? 'This Codex version does not support hook trust checks. Update Codex and try again.'
          : `Codex could not complete the request: ${String(message.error.message ?? 'app-server error')}`;
        pending.reject(new Error(reason));
      } else if ('result' in message) {
        pending.resolve(message.result);
      } else {
        pending.reject(new Error('Codex returned an invalid app-server response.'));
      }
    });
    let nextId = 0;
    const request = (method: string, params: unknown): Promise<unknown> => new Promise((resolve, reject) => {
      if (stopped) { reject(stopped); return; }
      const id = ++nextId;
      waiting.set(id, { resolve, reject });
      child!.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    await request('initialize', { clientInfo: { name: 'memindex-setup', title: null, version: '1' } });
    child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n');
    const list = async () => memindexHooks(await request('hooks/list', { cwds: [homeDir] }));
    let hooks = await list();
    const pending = hooks.filter(needsCodexHookTrust);
    if (apply && pending.length > 0) {
      await request('config/batchWrite', {
        edits: [{
          keyPath: 'hooks.state',
          value: Object.fromEntries(pending.map((hook) => [hook.key, { trusted_hash: hook.currentHash }])),
          mergeStrategy: 'upsert',
        }],
        filePath: null,
        expectedVersion: null,
        reloadUserConfig: true,
      });
      hooks = await list();
      if (pending.some((expected) => !hooks.some((hook) => hook.key === expected.key
        && hook.currentHash === expected.currentHash && hook.trustStatus === 'trusted'))) {
        throw new Error('Codex did not confirm that the MemIndex hooks were trusted.');
      }
    }
    return { status: 'checked', hooks };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { status: 'missing', reason: 'Codex is not installed.' };
    }
    return { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer) clearTimeout(timer);
    lines?.close();
    if (process.platform === 'win32' && child?.pid && child.exitCode === null && child.signalCode === null) {
      // A .cmd launcher owns another process; stop that tree before closing its pipes.
      try {
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore', windowsHide: true, timeout: 2_000,
        });
      } catch {
      }
    }
    child?.stdin?.destroy();
    child?.kill('SIGKILL');
  }
}

export function checkCodexHookTrust(options: CodexHookTrustOptions = {}): Promise<CodexHookTrustResult> {
  return inspectCodexHooks(false, options);
}

export function trustCodexHooks(options: CodexHookTrustOptions = {}): Promise<CodexHookTrustResult> {
  return inspectCodexHooks(true, options);
}
