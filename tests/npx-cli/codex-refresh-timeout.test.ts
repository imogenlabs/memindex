import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { CODEX_REFRESH_TIMEOUT_MS, refreshCodexPluginCopy } from '../../src/services/integrations/CodexCliInstaller.js';

describe('refreshing the Codex copy during update', () => {
  it('stops a codex plugin add that hangs and says it timed out', () => {
    // A real child that outlives its limit, so the error is the one Node gives for a timeout.
    const result = refreshCodexPluginCopy(() =>
      spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { encoding: 'utf-8', timeout: 100 }));
    expect(result).toBe(`codex plugin add did not finish within ${CODEX_REFRESH_TIMEOUT_MS / 1000} seconds`);
  });

  it('gives update a finite wait', () => {
    expect(CODEX_REFRESH_TIMEOUT_MS).toBeGreaterThan(0);
    expect(CODEX_REFRESH_TIMEOUT_MS).toBeLessThanOrEqual(120_000);
  });
});
