import { expect, test } from 'bun:test';
import { buildDetachedWorkerDaemonSpawn, canStartProcessInOwnUserScope } from '../../src/services/infrastructure/ProcessManager.js';

test('a Linux session scope launches the shared worker in its own scope', () => {
  const scoped = buildDetachedWorkerDaemonSpawn('/runtime/bun', '/plugin/worker.cjs', {}, 'linux', false, true);
  expect(scoped.command).toBe('/usr/bin/systemd-run');
  expect(scoped.args).toEqual(['--user', '--scope', '--collect', '--', '/runtime/bun', '--no-install', '/plugin/worker.cjs', '--daemon']);
  const fallback = buildDetachedWorkerDaemonSpawn('/runtime/bun', '/plugin/worker.cjs', {}, 'linux', false, false);
  expect(fallback.command).toBe('/runtime/bun');
});

test.skipIf(process.platform === 'win32')('a failed scope probe falls back while a successful probe permits launch', () => {
  expect(canStartProcessInOwnUserScope(process.execPath, process.env, '/usr/bin/false')).toBe(false);
  expect(canStartProcessInOwnUserScope(process.execPath, process.env, '/usr/bin/true')).toBe(true);
});
