import { expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

for (const phase of ['handoff', 'stored', 'sent']) {
  it(`preserves a summary across SIGKILL after ${phase} without a duplicate send`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'summary-crash-'));
    let sends = 0;
    const requested = Promise.withResolvers<void>();
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch() {
      sends++;
      requested.resolve();
      if (phase === 'sent') await new Promise(() => {});
      return Response.json({ candidates: [{ content: { parts: [{ text:
        '<summary><request>Recovered summary</request><completed>Finished the task</completed></summary>' }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 } });
    } });
    const children: ReturnType<typeof Bun.spawn>[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const spawn = (kind: string) => {
      const child = Bun.spawn([process.execPath, 'tests/fixtures/worker/summary-crash.ts', kind], {
        cwd: process.cwd(), env: { ...process.env, MEMINDEX_DATA_DIR: directory,
          FIXTURE_PROVIDER_URL: `http://127.0.0.1:${server.port}` }, stdout: 'pipe', stderr: 'pipe',
      });
      children.push(child);
      return child;
    };
    try {
      const first = spawn(phase === 'sent' ? 'generate' : phase);
      const ready = phase === 'sent' ? requested.promise : (async () => {
        for await (const chunk of first.stdout as ReadableStream<Uint8Array>) {
          if (new TextDecoder().decode(chunk).includes(phase === 'handoff' ? 'HANDED_OFF' : 'STORED')) return;
        }
        throw new Error(await new Response(first.stderr).text());
      })();
      await Promise.race([ready, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Crash fixture never reached its checkpoint')), 15_000);
      })]);
      clearTimeout(timer);
      first.kill('SIGKILL');
      await first.exited;
      const restarted = spawn('restart');
      const code = await restarted.exited;
      const output = await new Response(restarted.stdout).text();
      expect(code, await new Response(restarted.stderr).text()).toBe(0);
      const result = JSON.parse(output.trim().split('\n').at(-1)!);
      expect(result.rows).toEqual(phase === 'sent' ? [] : [{ request: 'Recovered summary', prompt_number: 1 }]);
      expect(result.pending).toBe(0);
      expect(result.parked).toBe(phase === 'sent' ? 1 : 0);
      expect(sends).toBe(1);
    } finally {
      if (timer) clearTimeout(timer);
      for (const child of children) {
        if (child.exitCode === null) { child.kill('SIGKILL'); await child.exited; }
      }
      server.stop(true);
      removeTree(directory, tmpdir());
    }
  }, 30_000);
}
