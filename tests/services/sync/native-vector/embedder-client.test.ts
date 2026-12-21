import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { EmbedderGoneError, startEmbedderProcess } from '../../../../src/services/sync/native-vector/embedder-client.js';

const dir = mkdtempSync(join(tmpdir(), 'embedder-client-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fakeProcess(name: string, body: string): { command: string; args: string[] } {
  const script = join(dir, `${name}.ts`);
  writeFileSync(script, `process.on('disconnect', () => process.exit(0));\n${body}`);
  return { command: process.execPath, args: [script] };
}

const answering = `
process.on('message', ({ id, texts }) => {
  if (texts[0] === 'crash') process.exit(3);
  if (texts[0] === 'bad') return process.send({ type: 'failed', id, message: 'cannot read' });
  const until = Date.now() + (texts[0] === 'slow' ? 600 : 0);
  while (Date.now() < until) {}
  const data = Float32Array.from(texts.flatMap(text => [text.length, 0.5]));
  process.send({ type: 'vectors', id, data: Buffer.from(data.buffer).toString('base64') });
});
process.send({ type: 'ready' });`;

describe('search-by-meaning process', () => {
  it('returns the vectors in order and reports a note it cannot read', async () => {
    const extractor = (await startEmbedderProcess(() => {}, fakeProcess('answers', answering)))!;
    const { data, dims } = await extractor(['one', 'three'], {});
    expect(Array.from(data)).toEqual([3, 0.5, 5, 0.5]);
    expect(dims).toEqual([2, 2]);
    await expect(extractor(['bad'], {})).rejects.toThrow('cannot read');
    await extractor.dispose!();
  });

  it('leaves the worker free while the model computes', async () => {
    const extractor = (await startEmbedderProcess(() => {}, fakeProcess('busy', answering)))!;
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    await extractor(['slow'], {});
    clearInterval(timer);
    await extractor.dispose!();
    expect(ticks).toBeGreaterThan(10);
  });

  it('fails waiting requests and says so once when the process dies', async () => {
    let gone = 0;
    const extractor = (await startEmbedderProcess(() => { gone++; }, fakeProcess('crashes', answering)))!;
    const results = await Promise.allSettled([extractor(['crash'], {}), extractor(['after'], {})]);
    expect(results.map(result => result.status === 'rejected' && result.reason instanceof EmbedderGoneError)).toEqual([true, true]);
    await expect(extractor(['later'], {})).rejects.toBeInstanceOf(EmbedderGoneError);
    expect(gone).toBe(1);
  });

  it('does not report a stop the worker asked for', async () => {
    let gone = 0;
    const extractor = (await startEmbedderProcess(() => { gone++; }, fakeProcess('released', answering)))!;
    await extractor.dispose!();
    await Bun.sleep(100);
    expect(gone).toBe(0);
  });

  it('answers null when the model cannot load or the process cannot start', async () => {
    expect(await startEmbedderProcess(() => {}, fakeProcess('unavailable', `process.send({ type: 'unavailable' });`))).toBeNull();
    expect(await startEmbedderProcess(() => {}, { command: join(dir, 'missing-program'), args: [] })).toBeNull();
  });
});
