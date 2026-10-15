import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
for (const kind of ['read', 'write', 'edit', 'string-result', 'canonical-read', 'memory-control']) {
  it(`OpenClaw actual completion preserves ${kind}`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'owned-openclaw-tools-'));
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      child = Bun.spawn([process.execPath, 'tests/fixtures/openclaw/tool-completion.ts', kind], {
        cwd: process.cwd(), env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, MEMINDEX_WORKER_HOST: '127.0.0.1' }, stdout: 'pipe', stderr: 'pipe',
      });
      // A fresh process boots the fixture; on a busy CI runner that alone took over
      // 8 s (AMEM-22). The budget is a hang guard, and a timeout reports the child's
      // own output so a real hang explains itself.
      const timedOut = Symbol('timed out');
      const exit = await Promise.race([child.exited, new Promise<typeof timedOut>(resolve => {
        timer = setTimeout(() => resolve(timedOut), 25_000);
      })]);
      if (exit === timedOut) {
        child.kill();
        await child.exited;
        const partial = await new Response(child.stdout).text() + await new Response(child.stderr).text();
        throw new Error(`Owned OpenClaw fixture exceeded 25 seconds; its output so far:\n${partial}`);
      }
      const output = await new Response(child.stdout).text() + await new Response(child.stderr).text();
      console.log(output);
      expect(exit, output).toBe(0);
    } finally {
      if (timer) clearTimeout(timer);
      if (child && child.exitCode === null) { child.kill(); await child.exited; }
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 30_000);
}
