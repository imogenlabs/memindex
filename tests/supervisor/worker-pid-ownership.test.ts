import { describe, expect, it, mock } from 'bun:test';
import { spawn } from 'node:child_process';
import {
  captureProcessStartToken,
  signalOwnedWorker,
  verifyWorkerPidFileOwnership,
  type PidInfo,
  type WorkerCommandLineProbe,
} from '../../src/supervisor/process-registry.js';

function tokenlessRecordForThisProcess(): PidInfo {
  return { pid: process.pid, port: 38777, startedAt: new Date().toISOString() };
}

function linuxProbe(readCommandLine: (pid: number) => string): WorkerCommandLineProbe {
  return { platform: 'linux', readCommandLine };
}

const WORKER_COMMAND_LINE = [
  '/home/dev/.bun/bin/bun',
  '/home/dev/.claude/plugins/marketplaces/memindex/plugin/scripts/worker-service.cjs',
  '--daemon',
  '',
].join('\0');

describe('verifyWorkerPidFileOwnership: token-less worker PID records (#4270)', () => {
  it('rejects a live PID whose command line runs another program (the PID was reused)', () => {
    const probe = linuxProbe(() => ['/usr/bin/sleep', '600', ''].join('\0'));
    expect(verifyWorkerPidFileOwnership(tokenlessRecordForThisProcess(), probe)).toBe(false);
  });

  it('accepts a live PID whose command line runs worker-service.cjs', () => {
    const probe = linuxProbe(() => WORKER_COMMAND_LINE);
    expect(verifyWorkerPidFileOwnership(tokenlessRecordForThisProcess(), probe)).toBe(true);
  });

  it('keeps trusting the live PID when its command line cannot be read', () => {
    const probe = linuxProbe(() => {
      throw new Error('EACCES: permission denied, open /proc/4242/cmdline');
    });
    expect(verifyWorkerPidFileOwnership(tokenlessRecordForThisProcess(), probe)).toBe(true);
  });

  it('leaves token-less records alone off Linux', () => {
    const readCommandLine = mock(() => '/usr/bin/sleep\0');
    expect(verifyWorkerPidFileOwnership(tokenlessRecordForThisProcess(), { platform: 'darwin', readCommandLine })).toBe(true);
    expect(readCommandLine).not.toHaveBeenCalled();
  });

  it('rejects a dead PID without reading a command line', () => {
    const readCommandLine = mock(() => WORKER_COMMAND_LINE);
    const deadRecord: PidInfo = { pid: 2147483647, port: 38777, startedAt: new Date().toISOString() };
    expect(verifyWorkerPidFileOwnership(deadRecord, linuxProbe(readCommandLine))).toBe(false);
    expect(readCommandLine).not.toHaveBeenCalled();
  });

  const tokenSupported = process.platform === 'linux' || process.platform === 'darwin';
  it.if(tokenSupported)('decides a tokened record by its start token alone', () => {
    const readCommandLine = mock(() => '/usr/bin/sleep\0');
    const tokenedRecord: PidInfo = {
      ...tokenlessRecordForThisProcess(),
      startToken: captureProcessStartToken(process.pid) ?? undefined,
    };
    expect(tokenedRecord.startToken).toBeDefined();
    expect(verifyWorkerPidFileOwnership(tokenedRecord, linuxProbe(readCommandLine))).toBe(true);
    expect(readCommandLine).not.toHaveBeenCalled();
  });
});

describe('signalOwnedWorker', () => {
  it('sends SIGTERM to the live process the PID record names', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
    const exited = new Promise<NodeJS.Signals | null>(resolve => child.once('exit', (_code, signal) => resolve(signal)));
    await new Promise(resolve => child.once('spawn', resolve));
    const record: PidInfo = { pid: child.pid!, port: 38777, startedAt: new Date().toISOString(), startToken: captureProcessStartToken(child.pid!) ?? undefined };
    expect(await signalOwnedWorker(record)).toBe(true);
    expect(await exited).toBe('SIGTERM');
  });

  it('signals nothing for a record without a start token, since it cannot rule out a reused PID', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
    await new Promise(resolve => child.once('spawn', resolve));
    try {
      expect(await signalOwnedWorker({ pid: child.pid!, port: 38777, startedAt: new Date().toISOString() })).toBe(false);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('signals nothing when the recorded process was replaced by another one with the same PID', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
    await new Promise(resolve => child.once('spawn', resolve));
    try {
      expect(await signalOwnedWorker({ pid: child.pid!, port: 38777, startedAt: new Date().toISOString(), startToken: 'some-other-process' })).toBe(false);
    } finally {
      child.kill('SIGKILL');
    }
  });
});
