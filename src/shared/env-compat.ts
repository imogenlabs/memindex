/**
 * Agent Mem reads AGENT_MEM_* everywhere. Installs that still carry the
 * upstream CLAUDE_MEM_* names keep working: a legacy variable fills in its
 * AGENT_MEM_ twin when the twin is not set. AGENT_MEM_* always wins.
 *
 * Importing this module applies the fallback to process.env once, so it must
 * be the first import of any module that reads AGENT_MEM_* at load time.
 */
const LEGACY_PREFIX = 'CLAUDE_MEM_';
const CURRENT_PREFIX = 'AGENT_MEM_';

export function applyLegacyEnvFallback(env: NodeJS.ProcessEnv = process.env): void {
  for (const key of Object.keys(env)) {
    if (!key.startsWith(LEGACY_PREFIX)) continue;
    const current = CURRENT_PREFIX + key.slice(LEGACY_PREFIX.length);
    if (env[current] === undefined) env[current] = env[key];
  }
}

/** Same rule for a settings document: CLAUDE_MEM_X fills in a missing AGENT_MEM_X. */
export function withLegacySettingKeys<T extends Record<string, unknown>>(settings: T): T {
  let out: Record<string, unknown> | null = null;
  for (const key of Object.keys(settings)) {
    if (!key.startsWith(LEGACY_PREFIX)) continue;
    const current = CURRENT_PREFIX + key.slice(LEGACY_PREFIX.length);
    if (settings[current] !== undefined) continue;
    out ??= { ...settings };
    out[current] = settings[key];
  }
  return (out ?? settings) as T;
}

applyLegacyEnvFallback();
