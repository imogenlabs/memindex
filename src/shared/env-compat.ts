export const CURRENT_PREFIX = 'MEMINDEX_';
const PREVIOUS_PREFIX = 'AGENT_MEM_';
export const LEGACY_PREFIXES: readonly string[] = [PREVIOUS_PREFIX, 'CLAUDE_MEM_'];

export function isMemindexKey(key: string): boolean {
  return key.startsWith(CURRENT_PREFIX) || LEGACY_PREFIXES.some(prefix => key.startsWith(prefix));
}

export function legacyNamesOf(key: string): string[] {
  if (!key.startsWith(CURRENT_PREFIX)) return [];
  const rest = key.slice(CURRENT_PREFIX.length);
  return LEGACY_PREFIXES.map(prefix => prefix + rest);
}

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
