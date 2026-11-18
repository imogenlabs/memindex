import { afterEach, beforeEach, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startInstalledWorker } from '../src/npx-cli/commands/install.js';
import { createInstallSummary, InstallAbortError } from '../src/npx-cli/install/error-reporter.js';
import { resolveWorkerScript, type WorkerScriptSearchRoots } from '../src/shared/worker-script-resolution.js';
import { removeTree } from '../src/shared/safe-remove.js';

let base: string;
let roots: WorkerScriptSearchRoots;
const savedOverride = process.env.MEMINDEX_WORKER_SCRIPT_PATH;
const savedAutostart = process.env.MEMINDEX_WORKER_AUTOSTART;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'memindex-install-start-'));
  roots = { cacheRoot: join(base, 'cache'), marketplaceRoot: join(base, 'marketplace'), cwd: base };
  delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
  process.env.MEMINDEX_WORKER_AUTOSTART = 'true';
});
afterEach(() => {
  removeTree(base, tmpdir());
  if (savedOverride === undefined) delete process.env.MEMINDEX_WORKER_SCRIPT_PATH;
  else process.env.MEMINDEX_WORKER_SCRIPT_PATH = savedOverride;
  if (savedAutostart === undefined) delete process.env.MEMINDEX_WORKER_AUTOSTART;
  else process.env.MEMINDEX_WORKER_AUTOSTART = savedAutostart;
});

function plugin(root: string, complete: boolean): string {
  mkdirSync(join(root, 'scripts'), { recursive: true });
  const script = join(root, 'scripts', 'worker-service.cjs');
  writeFileSync(script, '// never executed\n');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ optionalDependencies: { '@huggingface/transformers': '*' } }));
  if (complete) {
    const model = join(root, 'node_modules', '@huggingface', 'transformers');
    mkdirSync(model, { recursive: true });
    writeFileSync(join(model, 'package.json'), '{}');
  }
  return script;
}

it.each([false, true])('install/update stops the old worker before starting the complete installed cache (upgrading: %s)', async upgrading => {
  const events: string[] = [];
  plugin(join(roots.marketplaceRoot, 'plugin'), false);
  writeFileSync(join(roots.marketplaceRoot, 'package.json'), JSON.stringify({ version: '1.7.2' }));
  if (upgrading) plugin(join(roots.cacheRoot, '1.7.1'), true);
  const selected = plugin(join(roots.cacheRoot, '1.7.2'), true);
  const result = await startInstalledWorker(38777, createInstallSummary(), {
    resolveScript: () => resolveWorkerScript(roots),
    stopWorker: async port => { events.push(`stop:${port}`); return { stopped: true, workerWasRunning: upgrading }; },
    startWorker: async (port, script) => { events.push(`start:${port}:${script}`); return 'ready'; },
  });
  expect(result).toBe('ready');
  expect(events).toEqual(['stop:38777', `start:38777:${selected}`]);
});

it('does not start a second worker if the existing worker fails to stop', async () => {
  plugin(join(roots.cacheRoot, '1.7.2'), true);
  let started = false;
  await expect(startInstalledWorker(38777, createInstallSummary(), {
    resolveScript: () => resolveWorkerScript(roots),
    stopWorker: async () => ({ stopped: false, workerWasRunning: true, blocker: { kind: 'worker-still-running', pid: 4242 } }),
    startWorker: async () => { started = true; return 'ready'; },
  })).rejects.toBeInstanceOf(InstallAbortError);
  expect(started).toBe(false);
});
