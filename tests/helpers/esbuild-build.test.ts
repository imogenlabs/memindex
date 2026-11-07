import { describe, expect, it } from 'bun:test';
import { build as rawBuild } from 'esbuild';
import { build, isEsbuildServiceGone } from './esbuild-build';

const tiny = { stdin: { contents: 'export const answer = 42;' }, bundle: true, write: false, logLevel: 'silent' } as const;

function esbuildServicePids(): number[] {
  const found = Bun.spawnSync(['pgrep', '-P', String(process.pid), '-f', 'esbuild']);
  return found.stdout.toString().split('\n').filter(Boolean).map(Number);
}

async function waitUntilServiceIsGone(): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      await rawBuild(tiny);
    } catch (error) {
      if (isEsbuildServiceGone(error)) return;
      throw error;
    }
    await Bun.sleep(20);
  }
  throw new Error('esbuild kept answering after its service was killed');
}

describe.skipIf(process.platform === 'win32')('build helper for tests', () => {
  it('starts a fresh esbuild service when the old one was killed', async () => {
    await build(tiny);
    const pids = esbuildServicePids();
    expect(pids.length).toBeGreaterThan(0);
    for (const pid of pids) process.kill(pid, 'SIGKILL');

    await waitUntilServiceIsGone();
    await expect(rawBuild(tiny)).rejects.toThrow(/no longer running/);

    const result = await build(tiny);
    expect(result.outputFiles?.[0]?.text).toContain('42');
  });

  it('still reports a bundling error as a bundling error', async () => {
    await expect(build({ ...tiny, stdin: { contents: 'import "./not-there-at-all";' } }))
      .rejects.toThrow(/Could not resolve/);
    expect((await build(tiny)).outputFiles?.[0]?.text).toContain('42');
  });
});
