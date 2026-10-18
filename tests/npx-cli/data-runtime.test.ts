import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import * as paths from '../../src/npx-cli/utils/paths.js';
import * as spawning from '../../src/shared/spawn.js';
import * as workerUtils from '../../src/shared/worker-utils.js';
import {
  runCleanupCommand, runExportCommand, runImportCommand, runSearchCommand,
} from '../../src/npx-cli/commands/runtime.js';
import { writeExportFile } from '../import/fixtures.js';
import { createCliFixture } from './data-cli-fixture.js';

const repo = resolve(import.meta.dir, '../..');
let f: ReturnType<typeof createCliFixture>;
let restore: Record<string, string | undefined>;
let cwd: string;
const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  f = createCliFixture();
  restore = Object.fromEntries(Object.keys(f.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, f.env);
  workerUtils.clearPortCache();
  cwd = process.cwd();
  process.chdir(f.cwd);
  // Source modules live under src/, whereas the shipped CLI lives under dist/.
  spies.push(spyOn(paths, 'npmPackageRootDirectory').mockReturnValue(repo));
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  process.chdir(cwd);
  for (const [key, value] of Object.entries(restore)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  workerUtils.clearPortCache();
  f.dispose();
});

// Execute the source handler as well as the subprocess CLI tests. Bun does not
// include child-process coverage in its parent lcov; the child here is still real.
async function runtime(command: (args: string[]) => void, args: string[]) {
  const spawn = spawning.spawnHidden;
  let stdout = '', stderr = '';
  let exitCode: number | undefined;
  const exit = spyOn(process, 'exit').mockImplementation(((code: number) => { exitCode = code; }) as never);
  const completed = Promise.withResolvers<number>();
  const instrument = spyOn(spawning, 'spawnHidden').mockImplementation((executable, argv, options) => {
    const child = spawn(executable, argv, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.on('data', chunk => { stdout += chunk; });
    child.stderr!.on('data', chunk => { stderr += chunk; });
    // Hang guard only; wait for the actual close event even when it fires.
    const guard = setTimeout(() => child.kill(), 60_000);
    child.once('error', completed.reject);
    child.once('close', code => { clearTimeout(guard); completed.resolve(code ?? -1); });
    return child;
  });
  try {
    command(args);
    const code = await completed.promise;
    expect(exitCode).toBe(code);
    return { code, stdout, stderr };
  } finally { instrument.mockRestore(); exit.mockRestore(); }
}

describe('npx-cli source handlers with real data commands', () => {
  it('imports relative paths, preserves sources and exports the real persisted rows', async () => {
    const source = writeExportFile(join(f.cwd, 'source.jsonl'));
    const before = readFileSync(source);
    expect((await runtime(runImportCommand, ['--from=source.jsonl', '--dry-run'])).code).toBe(0);
    expect(existsSync(join(f.data, 'memindex.db'))).toBe(false);
    expect((await runtime(runImportCommand, ['--from', 'source.jsonl'])).code).toBe(0);
    const db = new Database(join(f.data, 'memindex.db'), { readonly: true });
    try { expect(db.query('SELECT title FROM observations').all()).toHaveLength(1); }
    finally { db.close(); }
    const repeat = await runtime(runImportCommand, ['--from', source]);
    expect(repeat.stdout).toContain('Nothing new was added');
    expect(readFileSync(source)).toEqual(before);
    expect((await runtime(runExportCommand, ['--project=alpha', '--out=alpha.jsonl'])).code).toBe(0);
    expect(JSON.parse(readFileSync(join(f.cwd, 'alpha.jsonl'), 'utf8').split('\n')[0])).toMatchObject({ format: 'memindex-export' });
    const streamed = await runtime(runExportCommand, ['--project', 'alpha', '--out', '-']);
    expect(JSON.parse(streamed.stdout.split('\n')[0])).toMatchObject({ format: 'memindex-export' });
    expect((await runtime(runExportCommand, ['--project', 'absent'])).code).toBe(0);
    expect((await runtime(runCleanupCommand, ['--dry-run'])).stdout).toContain('Observer sessions:        0');
  }, 60_000);
});

describe('npx-cli search user memory', () => {
  it('encodes queries and returns matches, empty results and failures without writing data', async () => {
    expect(workerUtils.getWorkerPort()).toBe(Number(f.env.MEMINDEX_WORKER_PORT));
    let status = 200;
    let body = JSON.stringify({ observations: [{ id: 7, title: 'a saved memory' }] });
    const requests: string[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
      requests.push(new URL(request.url).pathname + new URL(request.url).search);
      return new Response(body, { status });
    } });
    process.env.MEMINDEX_WORKER_PORT = String(server.port);
    workerUtils.clearPortCache();
    expect(workerUtils.getWorkerPort()).toBe(server.port);
    const output: string[] = [];
    const errors: string[] = [];
    spies.push(spyOn(console, 'log').mockImplementation(value => { output.push(String(value)); }));
    spies.push(spyOn(console, 'error').mockImplementation(value => { errors.push(String(value)); }));
    spies.push(spyOn(process, 'exit').mockImplementation(((code: number) => { throw new Error(`exit ${code}`); }) as never));
    try {
      await runSearchCommand(['cache', '&', '日本語']);
      expect(JSON.parse(output.pop()!)).toEqual({ observations: [{ id: 7, title: 'a saved memory' }] });
      expect(requests).toEqual(['/api/search?query=' + encodeURIComponent('cache & 日本語')]);
      body = '{"observations":[]}';
      await runSearchCommand(['nothing']);
      expect(JSON.parse(output.pop()!)).toEqual({ observations: [] });
      for (const code of [404, 500]) {
        status = code;
        await expect(runSearchCommand(['error'])).rejects.toThrow('exit 1');
      }
      status = 200;
      body = 'invalid json';
      await expect(runSearchCommand(['bad-json'])).rejects.toThrow('exit 1');
      await expect(runSearchCommand([])).rejects.toThrow('exit 1');
      expect(errors.join('\n')).toContain('invalid JSON');
      expect(errors.join('\n')).toContain('HTTP 500');
      expect(errors.join('\n')).toContain('Usage:');
      // Verify dispatch too: a read never creates a memory database.
      body = '{"observations":[]}';
      const cli = await f.run(['search', 'nothing'], { MEMINDEX_WORKER_PORT: String(server.port) });
      expect(cli.code).toBe(0);
      expect(JSON.parse(cli.stdout)).toEqual({ observations: [] });
      expect(existsSync(join(f.data, 'memindex.db'))).toBe(false);
    } finally { await server.stop(true); }
    const refused = await f.run(['search', 'unavailable']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('Worker is not running');
    expect(existsSync(join(f.data, 'memindex.db'))).toBe(false);
  }, 60_000);
});
