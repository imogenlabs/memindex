import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Busy CI runners need startup headroom; fixture exit remains the completion event.
const FIXTURE_HANG_GUARD_MS = 45_000;

for (const mode of ['http', 'watcher']) {
  it(`preserves manual memory source through ${mode} persistence and semantic recall`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'manual-memory-source-'));
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Keep the transport and integration mocks out of the main test process.
      child = Bun.spawn([process.execPath, 'tests/fixtures/worker/manual-memory-source-scoping.ts', mode], {
        cwd: join(import.meta.dir, '../..'),
        env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, CLAUDE_CONFIG_DIR: join(dataDir, 'claude'),
          MEMINDEX_DEDUP_ENABLED: 'false' },
        stdout: 'pipe', stderr: 'pipe',
      });
      const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
      const exitCode = await Promise.race([child.exited, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Manual-memory ${mode} fixture exceeded 45 seconds`)), FIXTURE_HANG_GUARD_MS);
      })]);
      expect(exitCode, (await output).join('\n')).toBe(0);
    } finally {
      if (timer) clearTimeout(timer);
      if (child && child.exitCode === null) { child.kill(); await child.exited; }
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, FIXTURE_HANG_GUARD_MS + 15_000);
}
