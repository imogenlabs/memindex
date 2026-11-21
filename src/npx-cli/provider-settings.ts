import { spawnSync } from 'node:child_process';
import net from 'node:net';
import type { SettingsDefaults } from '../shared/SettingsDefaultsManager.js';

export const HOST_OBSERVER_DEFAULT_PORT = '38777';
export const HOST_OBSERVER_DUMMY_API_KEY = 'host-observer-local';

/** Both installation and runtime probes allow the same observer response time. */
export const HOST_OBSERVER_PROBE_TIMEOUT_MS = 1_000;
const HOST_OBSERVER_PROBE_CURL_MAX_TIME = String(HOST_OBSERVER_PROBE_TIMEOUT_MS / 1000);

export type HostObserverPortStatus = 'observer' | 'occupied' | 'free';

export type HostObserverPortProbe = (port: number) => HostObserverPortStatus;

export class HostObserverUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HostObserverUnavailableError';
  }
}

type SettingsLike = Partial<Record<keyof SettingsDefaults, unknown>>;

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function parsePort(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535) {
    return value;
  }
  const asString = nonEmptyString(value);
  if (!asString) return null;
  if (!/^\d+$/.test(asString)) return null;
  const parsed = Number(asString);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) return null;
  return parsed;
}

function looksLikeOpenAISuccess(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as {
      object?: unknown;
      data?: unknown;
      choices?: unknown;
    };
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    if (Array.isArray(parsed.choices)) return true;
    if (parsed.object === 'list') return true;
    if (Array.isArray(parsed.data) && parsed.data.some((item) => item && typeof item === 'object')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function parseCurlHttpResponse(stdout: string): { ok: boolean; status: number; body: string } | null {
  const lastNewline = stdout.lastIndexOf('\n');
  const statusText = (lastNewline === -1 ? stdout : stdout.slice(lastNewline + 1)).trim();
  const body = lastNewline === -1 ? '' : stdout.slice(0, lastNewline);
  const status = Number(statusText);
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return null;
  }
  return { ok: status >= 200 && status < 300, status, body };
}

async function canBindLoopback(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const server = net.createServer();
    const finish = (available: boolean) => {
      server.removeAllListeners();
      try {
        server.close();
      } catch {
      }
      resolve(available);
    };
    server.once('error', () => finish(false));
    server.listen(port, '127.0.0.1', () => finish(true));
  });
}

async function fetchLoopback(path: string, port: number, init?: RequestInit): Promise<{ ok: boolean; status: number; body: string } | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(HOST_OBSERVER_PROBE_TIMEOUT_MS),
    });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body };
  } catch {
    return null;
  }
}

export async function probeHostObserverPort(port: number): Promise<HostObserverPortStatus> {
  const headers = {
    Authorization: `Bearer ${HOST_OBSERVER_DUMMY_API_KEY}`,
    'Content-Type': 'application/json',
  };

  const models = await fetchLoopback('/v1/models', port, { headers });
  if (models?.ok && looksLikeOpenAISuccess(models.body)) return 'observer';

  const completions = await fetchLoopback('/v1/chat/completions', port, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: 'host-observer-probe',
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
    }),
  });
  if (completions?.ok && looksLikeOpenAISuccess(completions.body)) return 'observer';

  if (models || completions) return 'occupied';
  return (await canBindLoopback(port)) ? 'free' : 'occupied';
}

/** Synchronous install-time probe. Does not start a shim. */
export function probeHostObserverPortSync(port: number): HostObserverPortStatus {
  const auth = `Authorization: Bearer ${HOST_OBSERVER_DUMMY_API_KEY}`;
  const models = spawnSync('curl', [
    '-sS', '-m', HOST_OBSERVER_PROBE_CURL_MAX_TIME, '-w', '\n%{http_code}', '-H', auth,
    `http://127.0.0.1:${port}/v1/models`,
  ], {
    encoding: 'utf8',
    timeout: 2000,
  });
  const modelsResponse = parseCurlHttpResponse((models.stdout ?? '').toString());
  if (modelsResponse?.ok && looksLikeOpenAISuccess(modelsResponse.body)) return 'observer';

  const completions = spawnSync('curl', [
    '-sS', '-m', HOST_OBSERVER_PROBE_CURL_MAX_TIME, '-w', '\n%{http_code}', '-H', auth, '-H', 'Content-Type: application/json',
    '-d', '{"model":"host-observer-probe","messages":[{"role":"user","content":"ping"}],"max_tokens":1}',
    `http://127.0.0.1:${port}/v1/chat/completions`,
  ], { encoding: 'utf8', timeout: 2000 });
  const completionsResponse = parseCurlHttpResponse((completions.stdout ?? '').toString());
  if (completionsResponse?.ok && looksLikeOpenAISuccess(completionsResponse.body)) return 'observer';

  if (modelsResponse || completionsResponse) {
    return 'occupied';
  }

  const bind = spawnSync(process.execPath, ['-e', `
    const net = require('net');
    const server = net.createServer();
    server.once('error', () => process.exit(1));
    server.listen(${port}, '127.0.0.1', () => server.close(() => process.exit(0)));
  `], { timeout: 1500 });
  return bind.status === 0 ? 'free' : 'occupied';
}

export function hostObserverCandidatePorts(
  workerPort: string | number | undefined,
  env: NodeJS.ProcessEnv = process.env,
): number[] {
  const worker = parsePort(typeof workerPort === 'number' ? workerPort : nonEmptyString(workerPort));
  const configured = parsePort(env.MEMINDEX_HOST_OBSERVER_PORT);
  if (configured != null) return [configured];

  const preferred = parsePort(HOST_OBSERVER_DEFAULT_PORT) ?? 38777;
  const fallback = preferred + 1;
  return [preferred, fallback].filter((port) => worker == null || port !== worker);
}

export function resolveHostObserverPort(
  workerPort: string | number | undefined,
  env: NodeJS.ProcessEnv = process.env,
  probe: HostObserverPortProbe = probeHostObserverPortSync,
): string {
  const worker = parsePort(typeof workerPort === 'number' ? workerPort : nonEmptyString(workerPort));
  const configuredRaw = nonEmptyString(env.MEMINDEX_HOST_OBSERVER_PORT);
  if (configuredRaw) {
    const configured = parsePort(configuredRaw);
    if (configured == null) {
      throw new HostObserverUnavailableError(
        `MEMINDEX_HOST_OBSERVER_PORT=${configuredRaw} is not a valid port. Set it to the port your OpenAI-compatible observer already listens on.`,
      );
    }
    if (worker != null && configured === worker) {
      throw new HostObserverUnavailableError(
        `MEMINDEX_HOST_OBSERVER_PORT=${configured} is the memindex worker port. Point it at your OpenAI-compatible observer instead.`,
      );
    }
    const status = probe(configured);
    if (status === 'observer') return String(configured);
    if (status === 'occupied') {
      throw new HostObserverUnavailableError(
        `MEMINDEX_HOST_OBSERVER_PORT=${configured} is occupied by a process that is not an OpenAI-compatible observer. Stop that process or point MEMINDEX_HOST_OBSERVER_PORT at your observer.`,
      );
    }
    throw new HostObserverUnavailableError(
      `MEMINDEX_HOST_OBSERVER_PORT=${configured} has nothing listening. Start your OpenAI-compatible observer on that port, then rerun with --provider host.`,
    );
  }

  const candidates = hostObserverCandidatePorts(workerPort, env);
  for (const port of candidates) {
    const status = probe(port);
    if (status === 'observer') return String(port);
  }

  throw new HostObserverUnavailableError(
    `No OpenAI-compatible host observer is listening on 127.0.0.1:${candidates.join(' or ') || HOST_OBSERVER_DEFAULT_PORT}. Host mode uses an observer you already run; memindex does not start one. Start your observer, then rerun with --provider host. If it uses another port, set MEMINDEX_HOST_OBSERVER_PORT.`,
  );
}

export function buildHostObserverSettings(
  observerModel: 'cursor' | 'grok-bot',
  settings: SettingsLike,
  env: NodeJS.ProcessEnv = process.env,
  probe?: HostObserverPortProbe,
): Record<string, string> {
  const workerPort = parsePort(settings.MEMINDEX_WORKER_PORT)
    ?? nonEmptyString(settings.MEMINDEX_WORKER_PORT)
    ?? undefined;
  const port = resolveHostObserverPort(workerPort, env, probe ?? probeHostObserverPortSync);
  return {
    MEMINDEX_PROVIDER: 'openrouter',
    MEMINDEX_OPENROUTER_BASE_URL: `http://127.0.0.1:${port}/v1`,
    MEMINDEX_OPENROUTER_MODEL: observerModel,
    MEMINDEX_OPENROUTER_API_KEY: HOST_OBSERVER_DUMMY_API_KEY,
  };
}

export function buildAnthropicMaxLocalSettings(): Record<string, string> {
  return {
    MEMINDEX_PROVIDER: 'claude',
    MEMINDEX_CLAUDE_AUTH_METHOD: 'subscription',
    MEMINDEX_CLOUD_SYNC_TOKEN: '',
    MEMINDEX_CLOUD_SYNC_USER_ID: '',
    MEMINDEX_CLOUD_SYNC_HUB_URL: '',
    MEMINDEX_CLOUD_SYNC_DEVICE_ID: '',
    MEMINDEX_CLOUD_SYNC_DEVICE_NAME: '',
  };
}

export function buildPersonalOpenRouterSettings(
  apiKey: string,
  defaultOpenRouterModel: string,
): Record<string, string> {
  return {
    MEMINDEX_PROVIDER: 'openrouter',
    MEMINDEX_OPENROUTER_API_KEY: apiKey.trim(),
    MEMINDEX_OPENROUTER_BASE_URL: '',
    MEMINDEX_OPENROUTER_MODEL: defaultOpenRouterModel,
  };
}
