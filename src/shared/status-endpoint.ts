import { existsSync } from 'fs';
import { join } from 'path';
import { readJsonFileWithBom } from './atomic-json.js';
import { resolveDataDirFrom } from './data-dir.js';
import { probeHostFor } from './save-status.js';
import { settingsTarget } from './settings-document.js';
import { defaultWorkerPort, isIsolatedHome, isolatedWorkerPort, userWorkerPort } from './worker-isolation.js';

export interface StatusEndpoint {
  dataDir: string;
  host: string;
  port: number;
}

// Finds the worker the same way the hooks do, without loading the worker code, so the status line stays fast.
export function resolveStatusEndpoint(env: NodeJS.ProcessEnv, home: string): StatusEndpoint {
  const dataDir = resolveDataDirFrom(env, home);
  let settings: Record<string, unknown> = {};
  try {
    const file = join(dataDir, 'settings.json');
    if (existsSync(file)) {
      const raw = readJsonFileWithBom<unknown>(file);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) settings = settingsTarget(raw as Record<string, unknown>);
    }
  } catch {
  }
  const configured = parseInt(String(env.MEMINDEX_WORKER_PORT ?? settings.MEMINDEX_WORKER_PORT ?? ''), 10);
  let port = Number.isFinite(configured) ? configured : defaultWorkerPort(env, home);
  if (port === userWorkerPort(process.platform, home) && isIsolatedHome(env, home)) port = isolatedWorkerPort(dataDir);
  return { dataDir, host: probeHostFor(env.MEMINDEX_WORKER_HOST ?? settings.MEMINDEX_WORKER_HOST), port };
}
