import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const WORKER_UTILS_URL = pathToFileURL(join(REPO_ROOT, 'src', 'shared', 'worker-utils.ts')).href;
const sandboxDirs: string[] = [];

interface OutageScriptResult {
  exitCode: number | null;
  stderr: string;
  output: any;
}

function runOutageScript(body: string, threshold = 3): OutageScriptResult & { dataDir: string } {
  const dataDir = mkdtempSync(join(tmpdir(), 'memindex-worker-outage-'));
  sandboxDirs.push(dataDir);
  const source = `
    const w = await import(${JSON.stringify(WORKER_UTILS_URL)});
    const out = {};
    ${body}
    process.stdout.write('OUT=' + JSON.stringify(out));
  `;
  const child = Bun.spawnSync([process.execPath, '-e', source], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      MEMINDEX_DATA_DIR: dataDir,
      CLAUDE_CONFIG_DIR: dataDir,
      MEMINDEX_HOOK_FAIL_LOUD_THRESHOLD: String(threshold),
      MEMINDEX_TELEMETRY: '0',
    },
  });
  const stdout = new TextDecoder().decode(child.stdout);
  const match = /OUT=(.*)$/s.exec(stdout);
  return {
    dataDir,
    exitCode: child.exitCode,
    stderr: new TextDecoder().decode(child.stderr),
    output: match ? JSON.parse(match[1]) : null,
  };
}

afterEach(() => {
  for (const dir of sandboxDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('worker outage never blocks the hook', () => {
  it('keeps counting past the threshold, exits 0, and writes one diagnostic per outage', () => {
    const result = runOutageScript(`
      out.counts = [];
      for (let i = 0; i < 5; i++) out.counts.push(await w.recordWorkerUnreachable());
    `);

    expect(result.exitCode).toBe(0);
    expect(result.output.counts).toEqual([1, 2, 3, 4, 5]);
    expect(result.stderr.match(/memindex worker unreachable/g)?.length).toBe(1);
    expect(result.stderr).toContain('memindex worker unreachable for 3 consecutive hooks');
    expect(result.stderr).toContain('your prompts are not blocked');

    const state = JSON.parse(readFileSync(join(result.dataDir, 'state', 'hook-failures.json'), 'utf-8'));
    expect(state).toMatchObject({ consecutiveFailures: 5, thresholdTripped: true });
  });
});

describe('consumeWorkerOutageNotice', () => {
  it('stays silent until the fail-loud latch trips', () => {
    const result = runOutageScript(`
      await w.recordWorkerUnreachable();
      await w.recordWorkerUnreachable();
      out.notice = await w.consumeWorkerOutageNotice('session-a');
    `);

    expect(result.exitCode).toBe(0);
    expect(result.output.notice).toBeNull();
  });

  it('shows the notice once per session per outage', () => {
    const result = runOutageScript(`
      for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();
      out.first = await w.consumeWorkerOutageNotice('session-a');
      out.repeat = await w.consumeWorkerOutageNotice('session-a');
      out.otherSession = await w.consumeWorkerOutageNotice('session-b');
      out.otherSessionRepeat = await w.consumeWorkerOutageNotice('session-b');
      out.firstSessionAgain = await w.consumeWorkerOutageNotice('session-a');
      out.noSession = await w.consumeWorkerOutageNotice(undefined);
    `);

    expect(result.exitCode).toBe(0);
    expect(result.output.first).toContain('memindex worker unreachable for 3 consecutive hooks');
    expect(result.output.first).toContain('your prompts are not blocked');
    expect(result.output.first).toContain('npx memindex restart');
    // The agent reads this notice too, and is told to run the restart itself.
    expect(result.output.first).toContain('(Assistant: restart the worker yourself right now');
    expect(result.output.first).toContain('npx memindex status');
    expect(result.output.repeat).toBeNull();
    expect(result.output.otherSession).toContain('memindex worker unreachable');
    expect(result.output.otherSessionRepeat).toBeNull();
    expect(result.output.firstSessionAgain).toBeNull();
    expect(result.output.noSession).toBeNull();
  });

  it('notifies the same session again for the next outage after the worker recovers', () => {
    const result = runOutageScript(`
      for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();
      out.firstOutage = await w.consumeWorkerOutageNotice('session-a');
      await w.__resetWorkerFailureCounterForTesting();
      out.afterRecovery = await w.consumeWorkerOutageNotice('session-a');
      for (let i = 0; i < 3; i++) await w.recordWorkerUnreachable();
      out.secondOutage = await w.consumeWorkerOutageNotice('session-a');
    `);

    expect(result.exitCode).toBe(0);
    expect(result.output.firstOutage).toContain('memindex worker unreachable');
    expect(result.output.afterRecovery).toBeNull();
    expect(result.output.secondOutage).toContain('memindex worker unreachable');
  });
});
