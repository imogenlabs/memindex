import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';

let fixture: string;
beforeEach(() => { fixture = mkdtempSync(join(tmpdir(), 'memindex-harness-start-')); });
afterEach(() => { removeTree(fixture, tmpdir()); });

function plugin(root: string, version: string, complete: boolean, runner = true): string {
  const scripts = join(root, 'scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    version, dependencies: { 'fixture-library': '1.0.0' },
    optionalDependencies: { '@huggingface/transformers': '1.0.0' },
  }));
  writeFileSync(join(scripts, 'worker-service.cjs'), '// never executed\n');
  if (runner) writeFileSync(join(scripts, 'bun-runner.js'), '// never executed\n');
  if (complete) {
    for (const name of ['fixture-library', '@huggingface/transformers']) {
      const dependency = join(root, 'node_modules', name);
      mkdirSync(dependency, { recursive: true });
      writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
    }
  }
  return join(scripts, 'worker-service.cjs');
}

function start(): { calls: Array<{ executable: string; args: string[] }>; error?: string } {
  const module = new URL('../../src/integrations/harness-worker.ts', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--eval', `
    const { mock } = await import('bun:test');
    const { EventEmitter } = await import('node:events');
    const childProcess = await import('node:child_process');
    const calls = [];
    mock.module('node:child_process', () => ({ ...childProcess, spawn: (executable, args) => {
      calls.push({ executable, args });
      const child = new EventEmitter();
      queueMicrotask(() => child.emit('close', 0));
      return child;
    }}));
    const { startHarnessWorker } = await import(${JSON.stringify(module)});
    let error;
    try { await startHarnessWorker(); } catch (caught) { error = caught.message; }
    console.log('HARNESS_RESULT=' + JSON.stringify({ calls, error }));
  `], {
    encoding: 'utf8', timeout: 15_000, cwd: fixture,
    env: {
      ...process.env, CLAUDE_CONFIG_DIR: join(fixture, 'claude'),
      MEMINDEX_DATA_DIR: join(fixture, 'data'), MEMINDEX_WORKER_SCRIPT_PATH: '',
      MEMINDEX_DEV_HOOK_SOURCE: '0',
    },
  });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  const output = result.stdout.split('\n').find(line => line.startsWith('HARNESS_RESULT='));
  if (!output) throw new Error('No harness result: ' + result.stderr + result.stdout);
  return JSON.parse(output.slice('HARNESS_RESULT='.length));
}

it('starts the complete cache worker and its adjacent runner instead of the incomplete marketplace copy', () => {
  const marketplace = join(fixture, 'claude', 'plugins', 'marketplaces', 'memindex');
  plugin(join(marketplace, 'plugin'), '1.7.2', false);
  writeFileSync(join(marketplace, 'package.json'), JSON.stringify({ version: '1.7.2' }));
  const cached = plugin(join(fixture, 'claude', 'plugins', 'cache', 'memindex', 'memindex', '1.7.2'), '1.7.2', true);
  const result = start();
  expect(result.error).toBeUndefined();
  expect(result.calls).toEqual([{ executable: process.execPath, args: [join(cached, '..', 'bun-runner.js'), cached, 'start'] }]);
});

it('uses the marketplace worker when no installed cache is available', () => {
  const marketplace = join(fixture, 'claude', 'plugins', 'marketplaces', 'memindex');
  const worker = plugin(join(marketplace, 'plugin'), '1.7.2', true);
  writeFileSync(join(marketplace, 'package.json'), JSON.stringify({ version: '1.7.2' }));
  expect(start().calls[0]?.args).toEqual([join(worker, '..', 'bun-runner.js'), worker, 'start']);
});

it('asks for installation without spawning when the chosen worker has no runner', () => {
  plugin(join(fixture, 'claude', 'plugins', 'cache', 'memindex', 'memindex', '1.7.2'), '1.7.2', true, false);
  expect(start()).toEqual({ calls: [], error: 'Run npx memindex install to install the worker.' });
});

it('asks for installation without spawning when no worker is installed', () => {
  expect(start()).toEqual({ calls: [], error: 'Run npx memindex install to install the worker.' });
});
