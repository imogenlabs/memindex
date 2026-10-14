// SPDX-License-Identifier: Apache-2.0

import { legacyNamesOf } from '../../shared/env-compat.js';

export type InstallRuntimeId = 'worker' | 'server';

/**
 * Normalize the user-supplied `--runtime <value>` flag to a canonical runtime
 * id. Accepts the legacy alias `server-beta` (what existing scripts emit) in
 * addition to the canonical `server`, and the default `worker`. Returns null
 * for an unknown value so the caller can fail fast with a clear error.
 */
export function normalizeRuntimeFlag(value: string | undefined): InstallRuntimeId | null {
  if (value === undefined) return 'worker';
  const normalized = value.trim().toLowerCase();
  if (normalized === '' || normalized === 'worker') return 'worker';
  if (normalized === 'server' || normalized === 'server-beta') return 'server';
  return null;
}

// Phase 1d back-compat: also clear the legacy MEMINDEX_SERVER_BETA_*
// settings keys so an uninstall fully tears down installs done before the
// rename.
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

// Settings written under the older AGENT_MEM_* or upstream CLAUDE_MEM_* names,
// which the loader still honors, so uninstall clears those too.
export const SERVER_RUNTIME_SETTINGS_KEYS: readonly string[] = Object.freeze([
  ...SERVER_RUNTIME_KEYS,
  ...SERVER_RUNTIME_KEYS.flatMap(legacyNamesOf),
]);
