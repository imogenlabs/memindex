/**
 * MemIndex reads MEMINDEX_* everywhere. Two older prefixes keep working, in
 * this order: AGENT_MEM_* (this product's earlier name), then CLAUDE_MEM_*
 * (upstream's). A fallback variable fills in its MEMINDEX_ twin when the twin
 * is not set, so MEMINDEX_X wins over AGENT_MEM_X, which wins over CLAUDE_MEM_X, in that order.
 *
 * Importing this module applies the fallback to process.env once, so it must
 * be the first import of any module that reads MEMINDEX_* at load time.
 */
export const CURRENT_PREFIX = 'MEMINDEX_';
/** This product's own earlier prefix. */
const PREVIOUS_PREFIX = 'AGENT_MEM_';
/** Older prefixes, highest precedence first. */
export const LEGACY_PREFIXES: readonly string[] = [PREVIOUS_PREFIX, 'CLAUDE_MEM_'];

/** True for a settings or env key under the current prefix or either older one. */
export function isMemindexKey(key: string): boolean {
  return key.startsWith(CURRENT_PREFIX) || LEGACY_PREFIXES.some(prefix => key.startsWith(prefix));
}

/** The older names a MEMINDEX_ key can still be written under, highest precedence first. */
export function legacyNamesOf(key: string): string[] {
  if (!key.startsWith(CURRENT_PREFIX)) return [];
  const rest = key.slice(CURRENT_PREFIX.length);
  return LEGACY_PREFIXES.map(prefix => prefix + rest);
}

/** The MEMINDEX_ name of a key written under an older prefix, or undefined. */
export function currentNameOf(key: string): string | undefined {
  const prefix = LEGACY_PREFIXES.find(p => key.startsWith(p));
  return prefix === undefined ? undefined : CURRENT_PREFIX + key.slice(prefix.length);
}

export function applyLegacyEnvFallback(env: NodeJS.ProcessEnv = process.env): void {
  for (const prefix of LEGACY_PREFIXES) {
    for (const key of Object.keys(env)) {
      if (!key.startsWith(prefix)) continue;
      const current = CURRENT_PREFIX + key.slice(prefix.length);
      if (env[current] === undefined) env[current] = env[key];
    }
  }
}

/** Same rule for a settings document: an older key fills in a missing MEMINDEX_ key. */
export function withLegacySettingKeys<T extends Record<string, unknown>>(settings: T): T {
  let out: Record<string, unknown> | null = null;
  for (const prefix of LEGACY_PREFIXES) {
    for (const key of Object.keys(settings)) {
      if (!key.startsWith(prefix)) continue;
      const current = CURRENT_PREFIX + key.slice(prefix.length);
      if ((out ?? settings)[current] !== undefined) continue;
      out ??= { ...settings };
      out[current] = settings[key];
    }
  }
  return (out ?? settings) as T;
}

applyLegacyEnvFallback();
