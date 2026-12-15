import os from 'os';
import { logger } from '../../utils/logger.js';

declare const __DEFAULT_PACKAGE_VERSION__: string;
const packageVersion =
  typeof __DEFAULT_PACKAGE_VERSION__ !== 'undefined' ? __DEFAULT_PACKAGE_VERSION__ : '0.0.0-dev';

export const DEFAULT_TELEMETRY_HOST = 'https://us.i.posthog.com';
// MemIndex's PostHog project key (US region). A PostHog project key is public and write-only by design.
export const BUILT_IN_TELEMETRY_KEY = 'phc_y8GsCKUDJ2TnEqan3hBpi2AkKAABikZLMb2GFjWemHYL';

export function getTelemetryApiKey(env: NodeJS.ProcessEnv = process.env): string {
  const key = env.MEMINDEX_TELEMETRY_KEY ?? BUILT_IN_TELEMETRY_KEY;
  return key === 'POSTHOG_PROJECT_KEY_PENDING' ? '' : key;
}

export function getTelemetryHost(): string {
  return process.env.MEMINDEX_TELEMETRY_HOST || DEFAULT_TELEMETRY_HOST;
}

export const MILLIS_EPOCH_FLOOR = 1_000_000_000_000;

export function asMs(col: string): string {
  return `CASE WHEN ${col} < ${MILLIS_EPOCH_FLOOR} THEN ${col} * 1000 ELSE ${col} END`;
}

export const PERSON_PROPERTY_KEYS = [
  'version',
  'os',
  'os_version',
  'is_wsl',
  'arch',
  'runtime',
  'locale',
  'ide',
  'provider',
  'runtime_mode',
  'install_method',
  'claude_code_version',
  'first_active_date',
  'db_observation_count',
  'db_session_count',
  'db_summary_count',
  'db_project_count',
  'db_size_mb',
  'install_age_days',
  'obs_count_7d',
  'obs_count_30d',
  'days_since_last_obs',
] as const;

export function buildPersonSet(
  scrubbed: Record<string, unknown>
): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  for (const key of PERSON_PROPERTY_KEYS) {
    if (scrubbed[key] !== undefined) set[key] = scrubbed[key];
  }
  return set;
}

function detectWsl(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    return Boolean(process.env.WSL_DISTRO_NAME) || os.release().toLowerCase().includes('microsoft');
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Telemetry: WSL detection failed; reporting is_wsl=false', undefined, err);
    return false;
  }
}

export function buildBaseProperties(): Record<string, unknown> {
  return {
    version: packageVersion,
    os: process.platform,
    os_version: os.release(),
    is_wsl: detectWsl(),
    arch: process.arch,
    runtime: process.versions.bun ? 'bun' : 'node',
    runtime_version: process.versions.bun ?? process.versions.node,
    node_version: process.versions.node,
    is_ci: Boolean(process.env.CI),
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
  };
}
