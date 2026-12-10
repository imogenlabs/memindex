import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { logger } from '../../src/utils/logger.js';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import { isZstdSupported } from '../../src/services/transcripts/zstd-frames.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import type { TranscriptSchema, WatchTarget } from '../../src/services/transcripts/types.js';

const canExerciseZstd = typeof zlib.zstdCompressSync === 'function' && isZstdSupported();
const root = mkdtempSync(join(tmpdir(), 'mi-watcher-bom-'));
afterAll(() => removeTree(root, tmpdir()));

const BOM = '\uFEFF';
const schema: TranscriptSchema = { name: 'bom', sessionIdPath: 'session', events: [] };
const firstRecord = { session: 'bom-session', cwd: '/bom-project', timestamp: '2020-01-01T00:00:00.000Z' };
const laterRecord = { session: 'bom-session', text: 'live turn' };

interface Tailer { readTask: Promise<void> | null }
interface WatcherProbe {
  handleLine(line: string): Promise<void>;
  addTailer(path: string, watch: WatchTarget, schema: TranscriptSchema): Promise<void>;
  startedAfterThisWatcher(path: string, isZstd: boolean, size: number): Promise<boolean>;
  tailers: Map<string, Tailer>;
  startedAtMs: number;
  processor: { primeSessionContext(entry: unknown): Promise<void> };
}

let loggerSpies: ReturnType<typeof spyOn>[] = [];
beforeEach(() => {
  loggerSpies = (['info', 'debug', 'warn', 'error'] as const)
    .map(level => spyOn(logger, level).mockImplementation(() => {}));
});
afterEach(() => loggerSpies.forEach(spy => spy.mockRestore()));

async function resumePastFirstRecord(path: string, contents: Buffer, resumeOffset: number): Promise<unknown[]> {
  writeFileSync(path, contents);
  const statePath = `${path}.state.json`;
  writeFileSync(statePath, JSON.stringify({ offsets: { [path]: resumeOffset } }));
  const watch: WatchTarget = { name: 'bom', path, schema };
  const watcher = new TranscriptWatcher({ version: 1, watches: [watch] }, statePath);
  const probe = watcher as unknown as WatcherProbe;
  const primed: unknown[] = [];
  probe.processor.primeSessionContext = async entry => { primed.push(entry); };
  probe.handleLine = async () => {};
  try {
    await probe.addTailer(path, watch, schema);
    await probe.tailers.get(path)?.readTask;
  } finally {
    watcher.stop();
  }
  return primed;
}

describe('a BOM-prefixed transcript', () => {
  it('primes a resumed JSONL tail from its first record', async () => {
    const path = join(root, 'resumed.jsonl');
    const first = BOM + JSON.stringify(firstRecord) + '\n';
    const contents = Buffer.from(first + JSON.stringify(laterRecord) + '\n');

    const primed = await resumePastFirstRecord(path, contents, Buffer.byteLength(first));

    expect(primed).toEqual([firstRecord]);
  });

  it.skipIf(!canExerciseZstd)('primes a resumed zstd tail from its first record', async () => {
    const path = join(root, 'resumed.jsonl.zstd');
    const firstFrame = zlib.zstdCompressSync(Buffer.from(BOM + JSON.stringify(firstRecord) + '\n'));
    const laterFrame = zlib.zstdCompressSync(Buffer.from(JSON.stringify(laterRecord) + '\n'));

    const primed = await resumePastFirstRecord(path, Buffer.concat([firstFrame, laterFrame]), firstFrame.length);

    expect(primed).toEqual([firstRecord]);
  });

  it('reads the first record time of a copied old transcript', async () => {
    const path = join(root, 'copied.jsonl');
    writeFileSync(path, BOM + JSON.stringify(firstRecord) + '\n' + JSON.stringify(laterRecord) + '\n');
    const watch: WatchTarget = { name: 'bom', path, schema };
    const watcher = new TranscriptWatcher({ version: 1, watches: [watch] }, join(root, 'copied-state.json'));
    const probe = watcher as unknown as WatcherProbe;
    probe.startedAtMs = Date.now();

    const startedAfter = await probe.startedAfterThisWatcher(path, false, statSync(path).size);
    watcher.stop();

    expect(startedAfter).toBe(false);
  });
});
