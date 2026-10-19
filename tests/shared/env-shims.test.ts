import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

// Standalone scripts cannot import src/shared/env-compat.ts, so each carries the same
// one-line fallback loop. They must all agree: MEMINDEX_, then AGENT_MEM_, then CLAUDE_MEM_.
const SHIMS = [
  'plugin/scripts/bun-runner.js',
  'plugin/scripts/statusline-counts.js',
  'plugin/scripts/version-check.js',
  'plugin/skills/mode-creator/scripts/configure-telegram.mjs',
  'plugin/skills/mode-creator/scripts/install-mode.mjs',
  'plugin/skills/screenpipe/screenpipe.mjs',
  'scripts/grok-bot-session-inject.mjs',
  'scripts/resolve-data-dir.cjs',
  'integrations/cowork/scripts/memindex-hook.mjs',
  'integrations/omp/hooks/memindex.ts',
];
const ROOT = join(import.meta.dir, '../..');
const LOOP = /^for \(const p of \['AGENT_MEM_', 'CLAUDE_MEM_'\]\) for \(const k of Object\.keys\(process\.env\)\).*$/m;

function applyShim(file: string, env: Record<string, string>): Record<string, string> {
  const line = readFileSync(join(ROOT, file), 'utf8').match(LOOP)?.[0];
  if (!line) throw new Error(`${file} has no env fallback loop`);
  const process = { env: { ...env } };
  new Function('process', line)(process);
  return process.env;
}

describe('standalone env fallback loops', () => {
  for (const file of SHIMS) {
    it(`${file}: MEMINDEX_ beats AGENT_MEM_ beats CLAUDE_MEM_`, () => {
      const both = applyShim(file, { CLAUDE_MEM_WORKER_PORT: '1', AGENT_MEM_WORKER_PORT: '2' });
      expect(both.MEMINDEX_WORKER_PORT).toBe('2');
      expect(applyShim(file, { CLAUDE_MEM_WORKER_PORT: '1' }).MEMINDEX_WORKER_PORT).toBe('1');
      expect(applyShim(file, { CLAUDE_MEM_WORKER_PORT: '1', AGENT_MEM_WORKER_PORT: '2', MEMINDEX_WORKER_PORT: '3' }).MEMINDEX_WORKER_PORT).toBe('3');
    });
  }
});
