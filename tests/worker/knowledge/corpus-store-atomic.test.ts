import { afterAll, expect, it, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CorpusStore } from '../../../src/services/worker/knowledge/CorpusStore.js';
import type { CorpusFile } from '../../../src/services/worker/knowledge/types.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

const root = fs.mkdtempSync(join(tmpdir(), 'memindex-corpus-atomic-'));
afterAll(() => removeTree(root, tmpdir()));

it('keeps the saved corpus readable when its replacement cannot be renamed', () => {
  const store = new CorpusStore();
  (store as any).corporaDir = root;
  const corpus: CorpusFile = {
    version: 1, name: 'saved', description: 'original', created_at: '2026-01-01', updated_at: '2026-01-01',
    filter: {}, stats: { observation_count: 0, token_estimate: 0, date_range: { earliest: '', latest: '' }, type_breakdown: {} },
    system_prompt: '', session_id: null, observations: [],
  };
  store.write(corpus);
  const originalWrite = fs.writeFileSync;
  const write = spyOn(fs, 'writeFileSync').mockImplementation((target: any, data: any, options: any) => {
    originalWrite(target, '{', options);
    throw new Error('disk full');
  });
  const rename = spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('disk full'); });
  try {
    expect(() => store.write({ ...corpus, description: 'replacement' })).toThrow('disk full');
    expect(store.read('saved')?.description).toBe('original');
    expect(fs.readdirSync(root)).toEqual(['saved.corpus.json']);
  } finally {
    write.mockRestore();
    rename.mockRestore();
  }
});
