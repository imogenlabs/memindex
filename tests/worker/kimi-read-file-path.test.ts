import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
// Busy CI runners need startup headroom; fixture exit remains the completion event.
const FIXTURE_HANG_GUARD_MS = 45_000;
for (const kind of ['capture-relative', 'capture-absolute', 'context-relative', 'context-absolute', 'legacy-read', 'write-control', 'capture-conflicting', 'context-conflicting']) {
  it(`Kimi Read file path reaches ${kind}`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'owned-kimi-read-'));
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      child = Bun.spawn([process.execPath, 'tests/fixtures/kimi/read-file-path.ts', kind], {
        cwd: process.cwd(), env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, KIMI_CODE_HOME: join(dataDir, 'kimi') },
        stdout: 'pipe', stderr: 'pipe',
      });
      const exit = await Promise.race([child.exited, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Owned Kimi fixture did not exit within ${FIXTURE_HANG_GUARD_MS} ms`)), FIXTURE_HANG_GUARD_MS);
      })]);
      const output = await new Response(child.stdout).text() + await new Response(child.stderr).text();
      console.log(output);
      expect(exit, output).toBe(0);
    } finally {
      if (timer) clearTimeout(timer);
      if (child && child.exitCode === null) { child.kill(); await child.exited; }
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, FIXTURE_HANG_GUARD_MS + 15_000);
}
