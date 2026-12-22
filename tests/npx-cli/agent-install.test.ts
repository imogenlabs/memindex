import { describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { EventEmitter } from 'node:events';
import * as spawn from '../../src/shared/spawn.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import * as setupRuntime from '../../src/npx-cli/install/setup-runtime.js';

import { describeInstallChoices, wantsNoPrompts, workerNotReadyMessage } from '../../src/npx-cli/install/agent-install.js';
import { describeWorkerJson, describeWorkerOutput, runStartCommand } from '../../src/npx-cli/commands/runtime.js';
import { finishWithExitCode } from '../../src/npx-cli/utils/exit.js';
import { openInBrowser, runViewerCommand, viewerLinks } from '../../src/npx-cli/commands/viewer.js';

const root = join(import.meta.dir, '..', '..');
const source = (relative: string) => readFileSync(join(root, relative), 'utf-8');

it('npx start requests extended readiness from the worker subprocess', () => {
  const pluginRoot = spyOn(workerUtils, 'resolvePluginRoot').mockReturnValue({
    root: join(root, 'plugin'), version: null, missingDependencies: [],
  });
  const bun = spyOn(setupRuntime, 'getBunPath').mockReturnValue(process.execPath);
  const child = spyOn(spawn, 'spawnHidden').mockReturnValue(new EventEmitter() as ReturnType<typeof spawn.spawnHidden>);
  try {
    runStartCommand();
    expect(child.mock.calls[0][1]).toEqual(['--no-install', join(root, 'plugin/scripts/worker-service.cjs'), 'start', '--wait-for-ready']);
  } finally {
    child.mockRestore();
    bun.mockRestore();
    pluginRoot.mockRestore();
  }
});

describe('install with no prompts (AC1)', () => {
  it('treats --yes, -y and --non-interactive as a request for no prompts', () => {
    expect(wantsNoPrompts(['install', '--yes'])).toBe(true);
    expect(wantsNoPrompts(['-y'])).toBe(true);
    expect(wantsNoPrompts(['install', '--non-interactive'])).toBe(true);
    expect(wantsNoPrompts(['install', '--ide', 'claude-code'])).toBe(false);
  });

  it('names every choice it made', () => {
    const lines = describeInstallChoices({
      ides: ['claude-code'], provider: 'claude', providerSource: 'default', runtime: 'worker',
      model: 'claude-haiku-4-5-20251001', autoStart: true,
    }).join('\n');
    expect(lines).toContain('agent claude-code');
    expect(lines).toContain('provider claude (default)');
    expect(lines).toContain('runtime worker');
    expect(lines).toContain('Model: claude-haiku-4-5-20251001');
    expect(lines).toContain('The worker starts when the install finishes.');
  });

  it('says so when the worker will not start', () => {
    const lines = describeInstallChoices({ ides: ['cursor'], provider: 'claude', providerSource: 'flag', runtime: 'worker', autoStart: false }).join('\n');
    expect(lines).toContain('(from --provider)');
    expect(lines).toContain('The worker will not start');
  });

  it('is wired to the installer: no prompt can wait when --yes is given', () => {
    const install = source('src/npx-cli/commands/install.ts');
    expect(install).toContain('const isInteractive = process.stdin.isTTY === true && !wantsNoPrompts(process.argv)');
    expect(install).not.toContain('process.stdin.isTTY)');
    expect(install).toContain('describeInstallChoices');
  });
});

describe('install starts the worker without a terminal (AC2)', () => {
  it('no longer skips the start because stdin is not a terminal', () => {
    const install = source('src/npx-cli/commands/install.ts');
    expect(install).toContain("const autoStartSkipped = options.noAutoStart === true || selectedRuntime === 'server';");
    expect(install).not.toContain('Skipped (non-TTY)');
  });

  it('fails the install with a plain message and the command to run when the worker is not ready', () => {
    const lines = workerNotReadyMessage('npx memindex start');
    expect(lines.join('\n')).toContain('Run: npx memindex start');
    const install = source('src/npx-cli/commands/install.ts');
    expect(install).toContain('const workerMissing = !autoStartSkipped && !workerAlive;');
    expect(install).toMatch(/workerMissing\) \{[\s\S]*?process\.exitCode = 1;/);
  });
});

describe('doctor exit (AC3)', () => {
  it('returns the code and never calls process.exit itself', () => {
    expect(source('src/npx-cli/commands/doctor.ts')).not.toContain('process.exit(');
    expect(source('src/npx-cli/index.ts')).toContain('finishWithExitCode(await runDoctorCommand())');
  });

  it('sets the exit code and keeps a short fallback', async () => {
    const target: { exitCode?: number | string | null } = {};
    const exits: number[] = [];
    finishWithExitCode(3, (code) => { exits.push(code); }, 5, target);
    expect(target.exitCode).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(exits).toEqual([3]);
  });
});

describe('start, stop, restart and status speak plainly (AC4)', () => {
  it('start turns the ready reply into a sentence', () => {
    const out = describeWorkerOutput('start', 0, '{"continue":true,"suppressOutput":true,"status":"ready"}\n');
    expect(out).toEqual({ text: 'MemIndex is running.', exitCode: 0 });
  });

  it('start keeps a warming note', () => {
    const out = describeWorkerOutput('start', 0, '{"continue":true,"status":"ready","message":"Worker started; still warming up"}');
    expect(out.text).toBe('MemIndex is running. Worker started; still warming up.');
  });

  it('start reports a failure in words and exits 1', () => {
    const out = describeWorkerOutput('start', 0, '{"continue":true,"status":"error","message":"Failed to start worker: port busy"}');
    expect(out.exitCode).toBe(1);
    expect(out.text).toContain('MemIndex could not start. Failed to start worker: port busy.');
    expect(out.text).toContain('npx memindex doctor');
  });

  it('stop and restart print one sentence', () => {
    expect(describeWorkerOutput('stop', 0, '')).toEqual({ text: 'MemIndex stopped.', exitCode: 0 });
    expect(describeWorkerOutput('restart', 0, 'Worker restart verified (pid: 4242, version: 1.4.0)\n'))
      .toEqual({ text: 'MemIndex restarted (version 1.4.0).', exitCode: 0 });
  });

  it('status folds the lines into a sentence', () => {
    const running = describeWorkerOutput('status', 0, 'Worker is running\n  PID: 4242\n  Port: 38777\n  Version: 1.4.0\n  Uptime: 12s\n');
    expect(running.text).toBe('MemIndex is running (version 1.4.0, port 38777, process 4242).');
    expect(describeWorkerOutput('status', 0, 'Worker is not running\n').text).toContain('Start it with: npx memindex start');
  });

  it('passes unknown output through untouched', () => {
    expect(describeWorkerOutput('status', 0, 'something else\n').text).toBe('something else');
  });

  it('gives machine-readable output behind --json', () => {
    const ready = '{"continue":true,"status":"ready","suppressOutput":true}';
    expect(describeWorkerJson('start', 0, ready + '\n')).toEqual({ text: ready, exitCode: 0 });
    expect(JSON.parse(describeWorkerJson('status', 0, 'Worker is running\n  PID: 4242\n  Port: 38777\n  Version: 1.4.0\n').text))
      .toEqual({ running: true, pid: 4242, port: 38777, version: '1.4.0' });
    expect(JSON.parse(describeWorkerJson('status', 0, 'Worker is running\n  PID: 4242\n', 'no sign-in').text))
      .toEqual({ running: true, pid: 4242, noteWriterProblem: 'no sign-in' });
    expect(JSON.parse(describeWorkerJson('status', 0, 'Worker is not running\n').text)).toEqual({ running: false });
    expect(JSON.parse(describeWorkerJson('stop', 0, '').text)).toEqual({ stopped: true });
    expect(JSON.parse(describeWorkerJson('restart', 0, 'Worker restart verified (pid: 1, version: 1.4.0)').text)).toEqual({ restarted: true, version: '1.4.0' });
    expect(source('src/npx-cli/index.ts')).toContain('runStartCommand(args.slice(1))');
  });

  it('never falls back to raw text under --json', () => {
    const busy = describeWorkerJson('status', 0, 'Worker port 38777 is in use but health is unreachable (worker may be wedged or still booting)\n');
    expect(JSON.parse(busy.text)).toMatchObject({ running: false, portInUse: true });
    const unknown = describeWorkerJson('status', 0, 'something odd\n');
    expect(JSON.parse(unknown.text)).toEqual({ ok: false, message: 'something odd' });
    expect(unknown.exitCode).toBe(1);
    const failedStop = describeWorkerJson('stop', 2, 'boom');
    expect(JSON.parse(failedStop.text)).toEqual({ ok: false, message: 'boom' });
    expect(failedStop.exitCode).toBe(2);
    const silent = describeWorkerJson('restart', 3, '');
    expect(JSON.parse(silent.text).ok).toBe(false);
    expect(silent.exitCode).toBe(3);
    const startFail = describeWorkerJson('start', 0, '{"continue":true,"status":"error","message":"nope"}');
    expect(JSON.parse(startFail.text).status).toBe('error');
    expect(startFail.exitCode).toBe(1);
    expect(JSON.parse(describeWorkerJson('start', 0, 'garbage').text).ok).toBe(false);
  });
});

describe('the viewer link keeps its secret out of the install output (AC5)', () => {
  it('the installer prints the plain address and points to the viewer command', () => {
    const install = source('src/npx-cli/commands/install.ts');
    expect(install).not.toContain('authenticatedViewerUrl');
    expect(install).toContain("const workerBaseUrl = `http://${workerUrlHost}:${actualPort}`;");
    expect(install).toContain('npx memindex viewer');
  });

  it("routes the 'viewer' command to the viewer module", () => {
    expect(source('src/npx-cli/index.ts')).toContain("case 'viewer'");
    expect(source('src/npx-cli/index.ts')).toContain("'./commands/viewer.js'");
  });

  it('npx memindex viewer --print shows the full link and nothing else', async () => {
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      await runViewerCommand(['--print']);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toBe(viewerLinks().fullLink);
    } finally {
      log.mockRestore();
    }
  });

  it('the address never carries a secret', () => {
    expect(viewerLinks().address).not.toContain('worker-secret');
    expect(viewerLinks().fullLink.startsWith(viewerLinks().address)).toBe(true);
  });
});

describe('the viewer opener is judged by its exit (AC5)', () => {
  const node = process.execPath;
  it('reports failure for an opener that exits non-zero', async () => {
    expect(await openInBrowser('http://x', 1500, { command: node, args: ['-e', 'process.exit(1)'] })).toBe(false);
  });

  it('reports failure for an opener that does not exist', async () => {
    expect(await openInBrowser('http://x', 1500, { command: 'memindex-no-such-opener', args: [] })).toBe(false);
  });

  it('reports success when the opener exits 0', async () => {
    expect(await openInBrowser('http://x', 1500, { command: node, args: ['-e', 'process.exit(0)'] })).toBe(true);
  });

  it('counts an opener still running after the wait as success', async () => {
    expect(await openInBrowser('http://x', 100, { command: node, args: ['-e', 'setTimeout(() => {}, 3000)'] })).toBe(true);
  });

  it('waits for the exit instead of trusting the spawn', () => {
    const viewer = source('src/npx-cli/commands/viewer.ts');
    expect(viewer).not.toContain("child.once('spawn'");
    expect(viewer).toContain("child.once('exit'");
    expect(viewer).toContain('resolve(code === 0)');
  });
});
