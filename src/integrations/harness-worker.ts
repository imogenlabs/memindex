import { HOOK_TIMEOUTS, getTimeout } from '../shared/hook-constants.js';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { isConnectionRefusedError } from '../shared/connection-errors.js';
import { expandHome } from '../shared/expand-home.js';
import { isMemindexKey, legacyNamesOf } from '../shared/env-compat.js';
import { verifiedWorkerAuth } from '../shared/worker-auth.js';
import { defaultWorkerPort } from '../shared/worker-isolation.js';
import { resolveWorkerScript } from '../shared/worker-script-resolution.js';

const TIMEOUT_MS = 5_000;
const CONTEXT_TIMEOUT_BOUNDS = { min: 500, max: 300_000 } as const;

function readHarnessSettingsFile(): Record<string, unknown> {
  const dataDir = expandHome(process.env.MEMINDEX_DATA_DIR || process.env.AGENT_MEM_DATA_DIR || join(homedir(), '.memindex'));
  try {
    const document = JSON.parse(readFileSync(join(dataDir, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
    const nested = document?.env;
    return nested && typeof nested === 'object' && !Array.isArray(nested)
      && Object.keys(nested).some(isMemindexKey) ? nested : document ?? {};
  } catch {
    return {};
  }
}

function harnessSetting(): (key: string, fallback: string) => string {
  const settings = readHarnessSettingsFile();
  const stored = (key: string): string => {
    const value = settings[key];
    return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
      ? String(value) : '';
  };
  return (key: string, fallback: string): string =>
    process.env[key] || legacyNamesOf(key).map(name => process.env[name]).find(Boolean) || stored(key) || legacyNamesOf(key).map(stored).find(Boolean) || fallback;
}

export function readHarnessBooleanSetting(key: string, fallback = false): boolean {
  const envKeys = [key, ...legacyNamesOf(key)];
  for (const name of envKeys) {
    const envVal = process.env[name];
    if (envVal === 'true') return true;
    if (envVal === 'false') return false;
  }
  const settings = readHarnessSettingsFile();
  for (const name of envKeys) {
    const saved = settings[name];
    if (saved === true || saved === 'true') return true;
    if (saved === false || saved === 'false') return false;
  }
  return fallback;
}

export function resolveHarnessContextTimeoutMs(): number {
  const fallback = getTimeout(HOOK_TIMEOUTS.API_REQUEST);
  const raw = harnessSetting()('MEMINDEX_API_TIMEOUT_MS', String(fallback)).trim();
  const parsed = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return parsed >= CONTEXT_TIMEOUT_BOUNDS.min && parsed <= CONTEXT_TIMEOUT_BOUNDS.max ? parsed : fallback;
}

export function resolveHarnessWorkerUrl(): string {
  const setting = harnessSetting();
  const configuredHost = setting('MEMINDEX_WORKER_HOST', '127.0.0.1');
  const host = configuredHost === 'localhost' ? '127.0.0.1' : configuredHost;
  const port = setting('MEMINDEX_WORKER_PORT', String(defaultWorkerPort()));
  return 'http://' + (host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host) + ':' + port;
}

let starting: Promise<void> | undefined;

export function startHarnessWorker(): Promise<void> {
  if (starting) return starting;
  const worker = resolveWorkerScript()?.scriptPath;
  const runner = worker && join(dirname(worker), 'bun-runner.js');
  if (!worker || !runner || !existsSync(runner)) {
    return Promise.reject(new Error('Run npx memindex install to install the worker.'));
  }
  const attempt = new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [runner, worker, 'start'], {
      stdio: 'ignore', windowsHide: true, timeout: 15_000,
    });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('memindex worker could not start')));
  });
  starting = attempt.finally(() => { starting = undefined; });
  return starting;
}

export function createHarnessWorkerClient() {
  let baseUrl = resolveHarnessWorkerUrl();
  let contextTimeoutMs = resolveHarnessContextTimeoutMs();
  return {
    reset(): void { baseUrl = resolveHarnessWorkerUrl(); contextTimeoutMs = resolveHarnessContextTimeoutMs(); },
    async ready(): Promise<void> {
      baseUrl = resolveHarnessWorkerUrl();
      try {
        const response = await fetch(baseUrl + '/api/health', { signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (response.ok) return;
        throw new Error('memindex health check returned ' + response.status);
      } catch (error) {
        if (!isConnectionRefusedError(error)) throw error;
        await startHarnessWorker();
        baseUrl = resolveHarnessWorkerUrl();
      }
    },
    async request(route: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS): Promise<Response> {
      baseUrl = resolveHarnessWorkerUrl();
      const url = baseUrl + route;
      const verified = await verifiedWorkerAuth(url, init, { timeoutMs, signal: init.signal ?? undefined });
      const response = await fetch(url, {
        ...verified, signal: init.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) throw new Error('memindex ' + route + ' returned ' + response.status);
      return response;
    },
    async context(query: URLSearchParams): Promise<string> {
      return (await this.request('/api/context/inject?' + query, {}, contextTimeoutMs)).text();
    },
    async post(route: string, body: unknown): Promise<Response> {
      // Bun before 1.4 can transparently replay a POST if a reused socket closes
      // before the acknowledgement. Give each live handoff a fresh socket.
      return this.request(route, { method: 'POST', keepalive: false, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    },
  };
}
