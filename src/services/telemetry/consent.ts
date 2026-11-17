import { join } from 'path';
import { mkdirSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { resolveDataDir } from '../../shared/paths.js';
import { readJsonSafe } from '../../utils/json-utils.js';
import { logger } from '../../utils/logger.js';
import { getTelemetryApiKey } from './common.js';

export type TelemetryConfig = {
  enabled?: boolean;
  installId: string;
  decidedAt: string;
};

const TELEMETRY_CONFIG_FILENAME = 'telemetry.json';

function isDoNotTrackSet(env: NodeJS.ProcessEnv): boolean {
  const value = env.DO_NOT_TRACK;
  if (value === undefined || value === '') return false;
  return value !== '0' && value !== 'false';
}

export type TelemetryConsentSource = 'DO_NOT_TRACK' | 'env' | 'no-key' | 'ci-or-test' | 'config' | 'default';

export type TelemetryConsentExplanation = {
  enabled: boolean;
  source: TelemetryConsentSource;
};

export function explainTelemetryConsent(
  env: NodeJS.ProcessEnv,
  config: TelemetryConfig | null
): TelemetryConsentExplanation {
  if (isDoNotTrackSet(env)) return { enabled: false, source: 'DO_NOT_TRACK' };

  const override = env.MEMINDEX_TELEMETRY?.toLowerCase();
  if (override === '0' || override === 'false' || override === 'off') {
    return { enabled: false, source: 'env' };
  }
  if (!getTelemetryApiKey(env)) return { enabled: false, source: 'no-key' };

  const forceEnabled = override === '1' || override === 'true' || override === 'on';
  if (!forceEnabled && (env.CI !== undefined || env.NODE_ENV === 'test' || env.BUN_TEST !== undefined)) {
    return { enabled: false, source: 'ci-or-test' };
  }

  if (forceEnabled) {
    return { enabled: true, source: 'env' };
  }

  if (config?.enabled === true) return { enabled: true, source: 'config' };
  if (config?.enabled === false) return { enabled: false, source: 'config' };

  return { enabled: true, source: 'default' };
}

export function resolveTelemetryConsent(
  env: NodeJS.ProcessEnv,
  config: TelemetryConfig | null
): boolean {
  return explainTelemetryConsent(env, config).enabled;
}

export function isErrorTelemetryEnabled(env: NodeJS.ProcessEnv): boolean {
  const value = env.MEMINDEX_TELEMETRY_ERRORS?.toLowerCase();
  if (value === '0' || value === 'false' || value === 'off') return false;
  return true;
}

export function getTelemetryConfigPath(): string {
  return join(resolveDataDir(), TELEMETRY_CONFIG_FILENAME);
}

export function loadTelemetryConfig(): TelemetryConfig | null {
  let raw: Partial<TelemetryConfig> | null;
  try {
    raw = readJsonSafe<Partial<TelemetryConfig> | null>(getTelemetryConfigPath(), null);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('SYSTEM', 'Telemetry: corrupt telemetry.json; treating as no recorded consent', undefined, err);
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.installId !== 'string') return null;
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return null;
  return {
    enabled: raw.enabled,
    installId: raw.installId,
    decidedAt: typeof raw.decidedAt === 'string' ? raw.decidedAt : '',
  };
}

export function saveTelemetryConfig(config: TelemetryConfig): void {
  const dataDir = resolveDataDir();
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, TELEMETRY_CONFIG_FILENAME), JSON.stringify(config, null, 2) + '\n');
}

export function getOrCreateInstallId(): string {
  const existing = loadTelemetryConfig();
  if (existing?.installId) return existing.installId;

  const installId = randomUUID();
  saveTelemetryConfig({
    ...existing,
    installId,
    decidedAt: existing?.decidedAt ?? '',
  });
  return installId;
}
