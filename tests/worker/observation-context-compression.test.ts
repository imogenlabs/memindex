import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Busy CI runners need startup headroom; fixture exit remains the completion event.
const FIXTURE_HANG_GUARD_MS = 45_000;

for (const provider of ['gemini', 'gemini-control', 'claude']) {
  it(`keeps the claimed observation's prompt context during ${provider} field compression`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'memindex-compression-context-'));
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      child = Bun.spawn([process.execPath, join(import.meta.dir, '../fixtures/worker/observation-context-compression.ts'), provider],
        { env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdout: 'pipe', stderr: 'pipe' });
      const [exitCode, stdout, stderr] = await Promise.race([
        Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Owned provider fixture timed out')), FIXTURE_HANG_GUARD_MS); }),
      ]);
      expect({ exitCode, output: exitCode ? stdout + stderr : '' }).toEqual({ exitCode: 0, output: '' });
    } finally {
      clearTimeout(timer);
      if (child) { child.kill(); await child.exited; }
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, FIXTURE_HANG_GUARD_MS + 15_000);
}
