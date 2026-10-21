import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { logger } from '../../utils/logger.js';
import { ServerClient, type ServerClientConfig } from './server-client.js';

export type SelectedRuntime = 'worker' | 'server';

export interface ServerRuntimeContext {
  runtime: 'server';
  client: ServerClient;
  projectId: string;
  serverBaseUrl: string;
}

export interface WorkerRuntimeContext {
  runtime: 'worker';
}

export type RuntimeContext = ServerRuntimeContext | WorkerRuntimeContext;

export function selectRuntime(): SelectedRuntime {
  const settings = loadFromFileOnce();
  const raw = (settings.MEMINDEX_RUNTIME ?? 'worker').trim().toLowerCase();
  if (raw === 'server' || raw === 'server-beta') return 'server';
  return 'worker';
}

export function readServerConnectionSettings(): { serverBaseUrl: string; apiKey: string; projectId: string } {
  const settings = loadFromFileOnce();
  const pickFirstNonEmpty = (...candidates: Array<string | undefined>): string => {
    for (const c of candidates) {
      const trimmed = (c ?? '').trim();
      if (trimmed.length > 0) return trimmed;
    }
    return '';
  };
  return {
    serverBaseUrl: pickFirstNonEmpty(settings.MEMINDEX_SERVER_URL, settings.MEMINDEX_SERVER_BETA_URL),
    apiKey: pickFirstNonEmpty(settings.MEMINDEX_SERVER_API_KEY, settings.MEMINDEX_SERVER_BETA_API_KEY),
    projectId: pickFirstNonEmpty(settings.MEMINDEX_SERVER_PROJECT_ID, settings.MEMINDEX_SERVER_BETA_PROJECT_ID),
  };
}

export function buildServerContext(): ServerRuntimeContext | null {
  const { serverBaseUrl, apiKey, projectId } = readServerConnectionSettings();

  if (!serverBaseUrl) {
    logger.warn('HOOK', '[server-fallback] reason=missing_base_url');
    return null;
  }
  if (!apiKey) {
    logger.warn('HOOK', '[server-fallback] reason=missing_api_key');
    return null;
  }
  if (!projectId) {
    logger.warn('HOOK', '[server-fallback] reason=missing_project_id');
    return null;
  }

  const config: ServerClientConfig = {
    serverBaseUrl,
    apiKey,
  };
  return {
    runtime: 'server',
    client: new ServerClient(config),
    projectId,
    serverBaseUrl,
  };
}

export function resolveRuntimeContext(): RuntimeContext {
  if (selectRuntime() !== 'server') {
    return { runtime: 'worker' };
  }
  const ctx = buildServerContext();
  if (!ctx) {
    return { runtime: 'worker' };
  }
  return ctx;
}

export function logServerFallback(reason: string, details?: Record<string, unknown>): void {
  logger.warn('HOOK', `[server-fallback] reason=${reason}`, details ?? {});
}
