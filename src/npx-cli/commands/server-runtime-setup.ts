import { legacyNamesOf } from '../../shared/env-compat.js';

export type InstallRuntimeId = 'worker' | 'server';

export function normalizeRuntimeFlag(value: string | undefined): InstallRuntimeId | null {
  if (value === undefined) return 'worker';
  const normalized = value.trim().toLowerCase();
  if (normalized === '' || normalized === 'worker') return 'worker';
  if (normalized === 'server' || normalized === 'server-beta') return 'server';
  return null;
}

const SERVER_RUNTIME_KEYS = [
  'MEMINDEX_RUNTIME',
  'MEMINDEX_SERVER_URL',
  'MEMINDEX_SERVER_API_KEY',
  'MEMINDEX_SERVER_PROJECT_ID',
  'MEMINDEX_SERVER_PREVIOUS_API_KEY_ID',
  'MEMINDEX_SERVER_BETA_URL',
  'MEMINDEX_SERVER_BETA_API_KEY',
  'MEMINDEX_SERVER_BETA_PROJECT_ID',
];

export const SERVER_RUNTIME_SETTINGS_KEYS: readonly string[] = Object.freeze([
  ...SERVER_RUNTIME_KEYS,
  ...SERVER_RUNTIME_KEYS.flatMap(legacyNamesOf),
]);
