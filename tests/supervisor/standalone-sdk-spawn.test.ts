import { afterEach, expect, it } from 'bun:test';
import * as registryModule from '../../src/supervisor/process-registry.js';
import type { SpawnedSdkProcess } from '../../src/supervisor/process-registry.js';
import { runShutdownCascade } from '../../src/supervisor/shutdown.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { guardSharedProcessRegistrySingleton } from './process-registry-singleton-guard.js';

guardSharedProcessRegistrySingleton('standalone-sdk-spawn');
const key = -(process.pid + 7000000);
const children: Array<{ child: SpawnedSdkProcess; exit: Promise<void> }> = [];
const spawnOptions = { command: process.execPath, args: ['--eval', 'setInterval(() => {}, 1000)'] };
afterEach(async () => {
  for (const { child, exit } of children.splice(0)) {
    try { child.kill('SIGKILL'); } catch {}
    await exit;
  }
});
function start(standalone = true) {
  const factory = standalone ? registryModule.createStandaloneSdkSpawnFactory(key) : registryModule.createSdkSpawnFactory(key);
  const child = factory(spawnOptions);
  const exit = new Promise<void>(resolve => child.once('exit', () => resolve()));
  children.push({ child, exit });
  return child;
}
it('keeps sibling standalone calls alive without consuming generation slots', async () => {
  for (let i = 0; i < 11; i++) start();
  const generation = start(false);
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(children.every(({ child }) => child.exitCode === null)).toBe(true);
  const records = registryModule.getProcessRegistry().getBySession(key);
  expect(records.filter(record => record.type === 'sdk-standalone')).toHaveLength(11);
  expect(records.filter(record => record.type === 'sdk')).toHaveLength(1);
  generation.kill('SIGTERM');
  await children.at(-1)!.exit;
  const slot = await registryModule.waitForSlot(1);
  slot.release();
});
it('reaps registered standalone children through the shutdown cascade', async () => {
  start(); start();
  const registry = registryModule.getProcessRegistry();
  expect(registry.getAll()).toHaveLength(2);
  expect(registry.getAll().every(record => record.sessionId === key)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'memindex-standalone-shutdown-'));
  try {
    await runShutdownCascade({ registry, pidFilePath: join(root, 'worker.pid') });
    expect(registry.getBySession(key)).toEqual([]);
  } finally { removeTree(root, tmpdir()); }
});
