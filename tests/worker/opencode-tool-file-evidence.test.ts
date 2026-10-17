import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
// Busy CI runners need startup headroom; fixture exit remains the completion event.
const FIXTURE_HANG_GUARD_MS = 45_000;
for (const kind of ['read', 'write', 'edit', 'patch-update', 'patch-move', 'legacy-read', 'custom-control']) {
  it(`OpenCode file evidence preserves ${kind}`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'owned-opencode-files-'));
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      child = Bun.spawn([process.execPath, 'tests/fixtures/opencode/tool-file-evidence.ts', kind], {
        cwd: process.cwd(), env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, MEMINDEX_WORKER_HOST: '127.0.0.1' }, stdout: 'pipe', stderr: 'pipe',
      });
      const exit = await Promise.race([child.exited, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Owned OpenCode fixture did not exit within ${FIXTURE_HANG_GUARD_MS} ms`)), FIXTURE_HANG_GUARD_MS);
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
