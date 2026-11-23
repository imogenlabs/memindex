import { afterAll, expect, it } from 'bun:test';
import { appendFileSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import { loadWatchState } from '../../src/services/transcripts/state.js';
import type { TranscriptSchema, WatchTarget } from '../../src/services/transcripts/types.js';

const root = mkdtempSync(join(tmpdir(), 'memindex-record-cap-'));
afterAll(() => removeTree(root, tmpdir()));
const cap = 64 * 1024 * 1024;
interface Tailer { readTask: Promise<void> | null; poke(): void; pendingRecordBytes: number }
interface Probe {
  handleLine(line: string): Promise<void>;
  addTailer(path: string, watch: WatchTarget, schema: TranscriptSchema): Promise<void>;
  tailers: Map<string, Tailer>;
}

it('drops an oversized unfinished record, then resumes at the following newline', async () => {
  const path = join(root, 'large.jsonl');
  const statePath = join(root, 'state.json');
  writeFileSync(path, Buffer.alloc(cap + 1, 120));
  const schema: TranscriptSchema = { name: 'record-cap', events: [] };
  const watch = { name: 'record-cap', path, schema };
  const watcher = new TranscriptWatcher({ version: 1, watches: [watch] }, statePath);
  const probe = watcher as unknown as Probe;
  const lines: string[] = [];
  probe.handleLine = async line => { lines.push(line); };
  await probe.addTailer(path, watch, schema);
  const tailer = probe.tailers.get(path)!;
  try {
    await tailer.readTask;
    expect(tailer.pendingRecordBytes).toBe(0);
    expect(loadWatchState(statePath).offsets[path]).toBe(0);
    appendFileSync(path, '\n{"next":true}\n');
    tailer.poke();
    await tailer.readTask;
    expect(lines).toEqual(['{"next":true}']);
    expect(loadWatchState(statePath).offsets[path]).toBe(statSync(path).size);
  } finally {
    watcher.stop();
    await tailer.readTask;
  }
});
