import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonFromStdin } from '../../src/cli/stdin-reader.js';

const BUN_RUNNER_PATH = join(import.meta.dir, '..', '..', 'plugin', 'scripts', 'bun-runner.js');

function loadCollectStdin(): (input: PassThrough, options?: { json?: boolean; timeoutMs?: number }) => Promise<Buffer | null> {
  const source = readFileSync(BUN_RUNNER_PATH, 'utf-8');
  const start = source.indexOf('function collectStdin(');
  const end = source.indexOf('\nconst stdinData = await collectStdin(', start);
  const fnSource = source.slice(start, end);
  return new Function(`${fnSource}\nreturn collectStdin;`)() as (
    input: PassThrough,
    options?: { json?: boolean; timeoutMs?: number },
  ) => Promise<Buffer | null>;
}

describe('hook stdin chunk-completion JSON.parse gate', () => {
  let parseSpy: ReturnType<typeof spyOn> | undefined;

  afterEach(() => {
    parseSpy?.mockRestore();
    parseSpy = undefined;
  });

  it('readJsonFromStdin skips JSON.parse on intermediate chunks that cannot complete an object', async () => {
    const stream = new PassThrough();
    parseSpy = spyOn(JSON, 'parse');

    const pending = readJsonFromStdin({ stdin: stream as unknown as NodeJS.ReadStream, safetyTimeoutMs: 2000 });
    stream.write('{"payload":"');
    for (let i = 0; i < 15; i++) {
      stream.write('x'.repeat(1024));
    }
    expect(parseSpy).toHaveBeenCalledTimes(0);

    stream.write('"}');
    const result = await pending;
    expect(result).toEqual({ payload: 'x'.repeat(15 * 1024) });
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });

  it('bun-runner collectStdin skips JSON.parse on intermediate chunks', async () => {
    const collectStdin = loadCollectStdin();
    const stream = new PassThrough();
    parseSpy = spyOn(JSON, 'parse');

    const pending = collectStdin(stream, { json: true, timeoutMs: 2000 });
    stream.write('{"tool":"Read","body":"');
    for (let i = 0; i < 15; i++) {
      stream.write('y'.repeat(1024));
    }
    expect(parseSpy).toHaveBeenCalledTimes(0);

    stream.write('"}');
    const result = await pending;
    expect(result?.toString('utf8')).toContain('"tool":"Read"');
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });
});
