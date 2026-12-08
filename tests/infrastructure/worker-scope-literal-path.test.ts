import { expect, spyOn, test } from 'bun:test';
import * as childProcess from 'node:child_process';
import { buildDetachedWorkerDaemonSpawn, canStartProcessInOwnUserScope } from '../../src/services/infrastructure/ProcessManager.js';

test('scope probes disable expansion and unsupported options fall back to direct launch', () => {
  const spawn = spyOn(childProcess, 'spawnSync').mockReturnValue({ status: 0, error: undefined } as any);
  try {
    expect(canStartProcessInOwnUserScope('/runtime/bun', {}, '/fixture/systemd-run')).toBe(true);
    expect(spawn.mock.calls[0][1]).toContain('--expand-environment=no');
    spawn.mockReturnValue({ status: 1, stderr: 'unrecognized option --expand-environment=no' } as any);
    const scoped = canStartProcessInOwnUserScope('/runtime/bun', {}, '/fixture/systemd-run');
    const launch = buildDetachedWorkerDaemonSpawn('/runtime/bun', '/mem${UNSET}/worker.cjs', {}, 'linux', false, scoped);
    expect(launch.command).toBe('/runtime/bun');
    expect(launch.args).toContain('/mem${UNSET}/worker.cjs');
  } finally { spawn.mockRestore(); }
});

test('scoped worker launches preserve literal dollar signs in runtime and script paths', () => {
  for (const [runtime, script] of [['/runtime/bun', '/mem${UNSET}/worker.cjs'], ['/runtime${UNSET}/bun', '/mem/worker.cjs']]) {
    const launch = buildDetachedWorkerDaemonSpawn(runtime, script, {}, 'linux', false, true);
    expect(launch.args).toContain('--expand-environment=no');
    expect(launch.args).toContain(runtime);
    expect(launch.args).toContain(script);
    const direct = buildDetachedWorkerDaemonSpawn(runtime, script, {}, 'darwin', false, false);
    expect(direct.args).not.toContain('--expand-environment=no');
  }
});
