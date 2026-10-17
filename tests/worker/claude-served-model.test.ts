import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Busy CI runners need startup headroom; fixture exit remains the completion event.
const FIXTURE_HANG_GUARD_MS = 45_000;

for (const kind of ['observation', 'override', 'summary', 'control', 'absent']) {
  it(`SDK served-model attribution preserves ${kind}`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'claude-served-model-'));
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Module mocks and SDK process ownership stay in this owned child.
      child = Bun.spawn([process.execPath, 'tests/fixtures/worker/claude-served-model.ts', kind], {
        cwd: process.cwd(), env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe',
      });
      const exitCode = await Promise.race([child.exited, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Owned SDK fixture exceeded 45 seconds')), FIXTURE_HANG_GUARD_MS);
      })]);
      const output = await new Response(child.stdout).text() + await new Response(child.stderr).text();
      expect(output).toContain('Owned SDK model attribution');
      expect(exitCode, output).toBe(0);
    } finally {
      if (timer) clearTimeout(timer);
      if (child && child.exitCode === null) { child.kill(); await child.exited; }
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, FIXTURE_HANG_GUARD_MS + 15_000);
}
