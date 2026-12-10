import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';

test('a directory-only event discovers transcripts throughout the changed subtree', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'watch-nested-move-'));
  const root = join(directory, 'sessions');
  const nested = join(root, 'workspace', 'session');
  mkdirSync(nested, { recursive: true });
  const file = join(nested, 'a.jsonl');
  writeFileSync(file, JSON.stringify({ cwd: '/work/project' }) + '\n');
  const schema: TranscriptSchema = { name: 'nested', events: [{ name: 'context', action: 'session_context', fields: { sessionId: { value: 's' }, cwd: 'cwd' } }] };
  const watch = { name: 'nested', path: root, schema };
  const watcher = new TranscriptWatcher({ version: 1, watches: [] }, join(directory, 'state.json'), 'in-process', 0);
  try {
    (watcher as any).handleRootWatchEvent(root, root, watch, schema, 'workspace');
    for (let i = 0; i < 50 && !(watcher as any).tailers.has(file); i++) await Bun.sleep(10);
    expect((watcher as any).tailers.has(file)).toBe(true);
  } finally { watcher.stop(); removeTree(directory, tmpdir()); }
});
