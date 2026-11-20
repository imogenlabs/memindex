import { afterEach, expect, test, spyOn } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as spawnModule from '../../src/shared/spawn.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import * as setupRuntime from '../../src/npx-cli/install/setup-runtime.js';
import { runMemoryIngestCommand, runHookCommand, runStartCommand } from '../../src/npx-cli/commands/runtime.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const spies: Array<{ mockRestore(): void }> = [];
let fixture: string | undefined;
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  if (fixture) removeTree(fixture, tmpdir());
  fixture = undefined;
});

for (const kind of ['memory', 'hook', 'start'] as const) {
  test(`disables implicit installation in the ${kind} CLI launcher`, () => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-bun-launch-'));
    mkdirSync(join(fixture, 'scripts'));
    for (const script of ['worker-service.cjs', 'hook-runner.cjs']) writeFileSync(join(fixture, 'scripts', script), '');
    let argv: readonly string[] = [];
    spies.push(
      spyOn(workerUtils, 'resolvePluginRoot').mockReturnValue({ root: fixture, version: 'test', missingDependencies: [] } as never),
      spyOn(setupRuntime, 'getBunPath').mockReturnValue('/tools/bun'),
      spyOn(spawnModule, 'spawnHidden').mockImplementation(((_runtime: string, args: readonly string[]) => {
        argv = args;
        return new EventEmitter();
      }) as typeof spawnModule.spawnHidden),
    );
    if (kind === 'hook') runHookCommand(['context']);
    else if (kind === 'start') runStartCommand([]);
    else runMemoryIngestCommand(['--dry-run']);
    expect(argv[0]).toBe('--no-install');
    expect(argv[1]).toBe(join(fixture, 'scripts', kind === 'hook' ? 'hook-runner.cjs' : 'worker-service.cjs'));
  });
}
