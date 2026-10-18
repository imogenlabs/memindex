// SPDX-License-Identifier: Apache-2.0
//
// AMEM-15: the generation worker exited every ~30 s because a never-resolving
// promise does not keep a process alive. These tests run real child processes.

import { describe, expect, it, spyOn } from 'bun:test';
import { spawn } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { holdProcessOpen } from '../../../src/server/runtime/hold-process-open.js';

const helper = join(import.meta.dir, '../../../src/server/runtime/hold-process-open.ts');

function exitsWithin(script: string, ms: number): Promise<boolean> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, ms);
    child.on('exit', () => { clearTimeout(timer); resolve(true); });
  });
}

describe('holdProcessOpen', () => {
  it('releases its event-loop handle without requiring a child process', () => {
    const clear = spyOn(globalThis, 'clearInterval');
    const release = holdProcessOpen();
    try {
      release();
      expect(clear).toHaveBeenCalledTimes(1);
      expect(clear).toHaveBeenCalledWith(expect.anything());
    } finally {
      release();
      clear.mockRestore();
    }
  });

  // The built worker is a CommonJS bundle: its wait sits inside an async
  // function that is called, not awaited at the top level.
  it('a never-resolving promise alone lets the process exit (the old worker)', async () => {
    expect(await exitsWithin('async function main() { await new Promise(() => {}); } main();', 3000)).toBe(true);
  });

  it('keeps the process running until released', async () => {
    const script = `import { holdProcessOpen } from ${JSON.stringify(helper)}; async function main() { holdProcessOpen(); await new Promise(() => {}); } main();`;
    expect(await exitsWithin(script, 1500)).toBe(false);
  });

  it('lets the process exit once released', async () => {
    const script = `import { holdProcessOpen } from ${JSON.stringify(helper)}; const release = holdProcessOpen(); release();`;
    expect(await exitsWithin(script, 3000)).toBe(true);
  });

  it('is what the generation worker uses to stay up', () => {
    const src = readFileSync(join(import.meta.dir, '../../../src/server/runtime/ServerService.ts'), 'utf8');
    const worker = src.slice(src.indexOf('export async function runServerGenerationWorker'));
    expect(worker.slice(0, worker.indexOf('\n}\n'))).toContain('holdProcessOpen()');
  });
});
