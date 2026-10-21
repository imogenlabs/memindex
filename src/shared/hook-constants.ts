const SESSION_INIT_HOOK_CAP_MS = 15_000;

export const PRECOMPACT_SUMMARY_TIMEOUT_MS = 90_000;

export const HOOK_TIMEOUTS = {
  HEALTH_CHECK: 3000,
  API_REQUEST: 30000,
  SESSION_INIT_HOOK_CAP: SESSION_INIT_HOOK_CAP_MS,
  SESSION_INIT_REQUEST: 10000,
  SESSION_INIT_REQUEST_MAX: SESSION_INIT_HOOK_CAP_MS - 1000,
  HOOK_READINESS_WAIT: 10000,
  POST_SPAWN_WAIT: 15000,
  READINESS_WAIT: 30000,
  PORT_IN_USE_WAIT: 3000,
  POWERSHELL_COMMAND: 10000,
  WINDOWS_MULTIPLIER: 1.5
} as const;

export const WEDGED_WORKER_UPTIME_DEFAULT_S = 300;
export const WEDGED_WORKER_UPTIME_BOUNDS_S = { min: 60, max: 86400 } as const;

export function readWedgedWorkerUptimeSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = Number.parseInt(env.MEMINDEX_WEDGED_WORKER_UPTIME_S ?? '', 10);
  return Number.isFinite(parsed)
    && parsed >= WEDGED_WORKER_UPTIME_BOUNDS_S.min
    && parsed <= WEDGED_WORKER_UPTIME_BOUNDS_S.max
    ? parsed
    : WEDGED_WORKER_UPTIME_DEFAULT_S;
}

export const HOOK_EXIT_CODES = {
  SUCCESS: 0,
} as const;

export const TOOL_HOOK_EVENTS = ['observation', 'file-context'] as const;
export type ToolHookEvent = (typeof TOOL_HOOK_EVENTS)[number];

function isEnvFlagOn(value: string | undefined): boolean {
  return value === '1';
}

export function isToolHookDisabledByEnv(
  event: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!(TOOL_HOOK_EVENTS as readonly string[]).includes(event)) {
    return false;
  }
  if (isEnvFlagOn(env.MEMINDEX_DISABLE_TOOL_HOOKS)) {
    return true;
  }
  if (event === 'observation' && isEnvFlagOn(env.MEMINDEX_DISABLE_OBSERVATION)) {
    return true;
  }
  if (event === 'file-context' && isEnvFlagOn(env.MEMINDEX_DISABLE_FILE_CONTEXT)) {
    return true;
  }
  return false;
}

export function hookProcessOverheadMs(platform: NodeJS.Platform = process.platform): number {
  return platform === 'win32' ? 8_000 : 5_000;
}

export function defaultSessionInitRequestTimeoutMs(platform: NodeJS.Platform = process.platform): number {
  return HOOK_TIMEOUTS.SESSION_INIT_HOOK_CAP - hookProcessOverheadMs(platform);
}

export function maxSessionInitRequestTimeoutMs(platform: NodeJS.Platform = process.platform): number {
  return platform === 'win32' ? defaultSessionInitRequestTimeoutMs(platform) : HOOK_TIMEOUTS.SESSION_INIT_REQUEST_MAX;
}

export function getTimeout(baseTimeout: number): number {
  return process.platform === 'win32'
    ? Math.round(baseTimeout * HOOK_TIMEOUTS.WINDOWS_MULTIPLIER)
    : baseTimeout;
}
