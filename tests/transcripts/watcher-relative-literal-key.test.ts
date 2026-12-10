import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import { loadWatchState, saveWatchState } from '../../src/services/transcripts/state.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';
import { removeTree } from '../../src/shared/safe-remove.js';

test('a root event reuses a relative literal tailer and its existing checkpoint', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'watch-relative-key-'));
  const absolute = join(directory, 'session.jsonl');
  const file = relative(process.cwd(), absolute);
  const line = JSON.stringify({ cwd: '/work/project' }) + '\n';
  writeFileSync(absolute, line);
  const statePath = join(directory, 'state.json');
  saveWatchState(statePath, { offsets: { [file]: Buffer.byteLength(line) } });
  const schema: TranscriptSchema = { name: 'relative', events: [{ name: 'context', action: 'session_context', fields: { sessionId: { value: 's' }, cwd: 'cwd' } }] };
  const watch = { name: 'relative', path: file, schema };
  const watcher = new TranscriptWatcher({ version: 1, watches: [] }, statePath, 'in-process', 0);
  try {
    await (watcher as any).addTailer(file, watch, schema);
    (watcher as any).handleRootWatchEvent(directory, file, watch, schema, 'session.jsonl');
    await Bun.sleep(30);
    expect([...(watcher as any).tailers.keys()]).toEqual([file]);
    expect(loadWatchState(statePath).offsets[file]).toBe(Buffer.byteLength(line));
    expect(loadWatchState(statePath).offsets[absolute]).toBeUndefined();
  } finally { watcher.stop(); removeTree(directory, tmpdir()); }
});
