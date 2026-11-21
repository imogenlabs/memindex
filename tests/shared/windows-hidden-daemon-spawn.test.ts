import { describe, it, expect } from 'bun:test';
import {
  buildDetachedWorkerDaemonSpawn,
  spawnDetachedWorkerDaemon,
} from '../../src/services/infrastructure/ProcessManager.js';
import { buildSpawnSyncInvocation } from '../../src/shared/spawn.js';
import { readFileSync } from 'fs';
import { join } from 'path';

const bun = String.raw`C:\Users\Test User\.bun\bin\bun.exe`;
const script = String.raw`C:\Users\Test User\plugin\scripts\worker-service.cjs`;

describe('Windows worker launch — no PowerShell', () => {
  it('starts bun on the script directly, with the path as one argument and no shell', () => {
    const { command, args, options } = buildDetachedWorkerDaemonSpawn(bun, script, {}, 'win32', true);
    expect(command).toBe(bun);
    expect(args).toEqual(['--no-install', script, '--daemon']);
    expect(options.detached).toBe(true);
    expect(options.stdio).toBe('ignore');
    expect('shell' in options).toBe(false);
  });

  it('never builds a PowerShell or encoded command line, even when setsid exists', () => {
    const { command, args } = buildDetachedWorkerDaemonSpawn(bun, script, {}, 'win32', true);
    const line = [command, ...args].join(' ').toLowerCase();
    expect(line).not.toContain('powershell');
    expect(line).not.toContain('encodedcommand');
    expect(line).not.toContain('start-process');
  });

  it('still uses setsid on POSIX when it is there, and plain bun when it is not', () => {
    const withSetsid = buildDetachedWorkerDaemonSpawn('/bun', '/w.cjs', {}, 'linux', true);
    expect(withSetsid.command).toBe('/usr/bin/setsid');
    expect(withSetsid.args).toEqual(['/bun', '--no-install', '/w.cjs', '--daemon']);
    const without = buildDetachedWorkerDaemonSpawn('/bun', '/w.cjs', {}, 'darwin', false);
    expect(without.command).toBe('/bun');
    expect(without.args).toEqual(['--no-install', '/w.cjs', '--daemon']);
  });

  it('runs the daemon from the data directory and hands it the caller environment', () => {
    const env = { MEMINDEX_WORKER_PORT: '39001' };
    const { options } = buildDetachedWorkerDaemonSpawn(bun, script, env, 'win32', false);
    expect(options.env).toBe(env);
    expect(options.cwd).not.toBe(process.cwd());
  });

  it('reports a launch failure as undefined instead of throwing', () => {
    // The win32 arm spawns the runtime itself, so a missing runtime is seen at once on any OS.
    const pid = spawnDetachedWorkerDaemon(join(process.cwd(), 'no-such-bun-binary'), script, {}, 'win32');
    expect(pid).toBeUndefined();
  });

  it('keeps the source free of PowerShell launching', () => {
    const source = readFileSync(
      join(import.meta.dir, '../../src/services/infrastructure/ProcessManager.ts'),
      'utf8',
    );
    const code = source.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
    expect(code).not.toMatch(/EncodedCommand|Start-Process|powershell/i);
  });

  it('buildSpawnSyncInvocation forces windowsHide even when options try to disable it', () => {
    const invocation = buildSpawnSyncInvocation(
      String.raw`C:\Tools\bin\tool.exe`,
      ['run'],
      { encoding: 'utf-8', stdio: 'ignore', windowsHide: false },
      'win32',
    );
    expect(invocation.options.windowsHide).toBe(true);
  });

  it('routes the hook lazy-spawn paths through spawnDetachedWorkerDaemon, never a raw detached spawn', () => {
    const source = readFileSync(join(import.meta.dir, '../../src/shared/worker-utils.ts'), 'utf8');
    expect(source).not.toContain('spawnHidden(');
    expect(source).toContain('spawnDetachedWorkerDaemon(');
  });
});
