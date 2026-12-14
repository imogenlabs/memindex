import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../../src/services/sqlite/SessionSearch.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

// Prompt search in relevance order returned the newest match first, the same
// as date order. With Chroma on, RRF then fused that date rank as if it were a
// keyword relevance rank. Prompts have no full-text index, so the matched
// prompts are ranked by BM25 computed in SQL.
describe('searchUserPrompts in relevance order', () => {
  let store: SessionStore;
  let search: SessionSearch;
  const DAY = 24 * 60 * 60 * 1000;
  const base = Date.UTC(2026, 10, 1);

  function seed(project: string, texts: string[]): void {
    const sessionDbId = store.createSDKSession(`content-${project}`, project, texts[0]);
    // Oldest first: the last text is the newest prompt.
    texts.forEach((text, index) => store.saveUserPrompt(`content-${project}`, index + 1, text, sessionDbId,
      undefined, undefined, base + index * DAY));
  }

  const texts = (query: string, options: Record<string, unknown> = {}) =>
    search.searchUserPrompts(query, { project: 'proj', ...options }).map(row => row.prompt_text);

  beforeEach(() => {
    store = new SessionStore(':memory:');
    search = new SessionSearch(store.db);
  });

  afterEach(() => {
    store.close();
  });

  it('ranks the prompt that is about the term above a newer passing mention', () => {
    seed('proj', [
      'Chroma keeps timing out; restart Chroma and check the Chroma logs',
      'Update the changelog. Also, unrelated: the docs mention chroma once in a long list of tools we use every day',
    ]);

    expect(texts('chroma')[0]).toStartWith('Chroma keeps timing out');
    expect(texts('chroma', { orderBy: 'date_desc' })[0]).toStartWith('Update the changelog');
  });

  it('weights a rare term above a common one', () => {
    seed('proj', [
      'worker zebra zebra',
      'worker worker zebra',
      ...Array.from({ length: 8 }, (_, i) => `worker note ${i}`),
    ]);

    expect(texts('worker zebra')).toEqual(['worker zebra zebra', 'worker worker zebra']);
  });

  it('ranks a Chinese, Japanese or Korean term the same way', () => {
    seed('proj', ['数据库连接失败，数据库日志为空', '今天的会议记录提到了数据库']);

    expect(texts('数据库')[0]).toBe('数据库连接失败，数据库日志为空');
  });

  it('keeps every term required, so ranking adds no matches', () => {
    seed('proj', ['chroma chroma chroma', 'chroma timeout']);

    expect(texts('chroma timeout')).toEqual(['chroma timeout']);
  });

  it('pages the ranked order without repeating a prompt', () => {
    // The prompt most about "retry" is the oldest.
    seed('proj', Array.from({ length: 6 }, (_, i) => `retry ${'retry '.repeat(5 - i)}the upload`));
    const all = texts('retry', { limit: 6 });
    const pages = [...texts('retry', { limit: 3 }), ...texts('retry', { limit: 3, offset: 3 })];

    expect(pages).toEqual(all);
    expect(all[0]).toBe(`retry ${'retry '.repeat(5)}the upload`);
  });

  it('reads document frequencies from the searched project only', () => {
    // In this project "zebra" is common and "deploy" is rare.
    seed('proj', ['deploy deploy zebra', 'deploy zebra zebra',
      ...Array.from({ length: 6 }, (_, i) => `zebra note ${i}`)]);
    // Across every project, "deploy" would be the common term.
    seed('other', Array.from({ length: 30 }, (_, i) => `deploy log ${i}`));

    expect(texts('deploy zebra')).toEqual(['deploy deploy zebra', 'deploy zebra zebra']);
  });

  it('counts a supplementary character as one occurrence, like a basic-plane one', () => {
    // Same code-point length and swapped counts of two equally frequent terms:
    // the prompts tie, so the newer one ranks first.
    seed('proj', ['𠮷xx', '𠮷𠮷x']);
    seed('bmp', ['吉xx', '吉吉x']);

    expect(texts('𠮷 x')).toEqual(['𠮷𠮷x', '𠮷xx']);
    expect(search.searchUserPrompts('吉 x', { project: 'bmp' }).map(row => row.prompt_text)).toEqual(['吉吉x', '吉xx']);
  });

  it('breaks a score tie by date, newest first', () => {
    seed('proj', ['ship the release', 'ship the release']);
    const rows = search.searchUserPrompts('release', { project: 'proj' });

    expect(rows.map(row => row.created_at_epoch)).toEqual([base + DAY, base]);
  });

  it('normalizes string-valued limit and offset numerically when paginating relevance results', () => {
    seed('proj', Array.from({ length: 6 }, (_, i) => `retry ${'retry '.repeat(5 - i)}the upload`));
    const all = texts('retry', { limit: 6 });
    const page = search.searchUserPrompts('retry', {
      project: 'proj',
      limit: '2' as unknown as number,
      offset: '2' as unknown as number,
    }).map(row => row.prompt_text);

    expect(page).toEqual(all.slice(2, 4));
  });

  it('keeps ranking and hydration within one read snapshot when a concurrent writer updates a prompt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'prompt-relevance-snapshot-'));
    const dbPath = join(dir, 'test.db');
    let writerStore: SessionStore | undefined;
    let readerDb: Database | undefined;
    try {
      writerStore = new SessionStore(dbPath);
      const sessionDbId = writerStore.createSDKSession('content-snap', 'proj', 'ship the release');
      writerStore.saveUserPrompt('content-snap', 1, 'ship the release', sessionDbId, undefined, undefined, base);

      readerDb = new Database(dbPath, { readonly: true });
      const origPrepare = readerDb.prepare.bind(readerDb);
      let mutated = false;
      (readerDb as unknown as { prepare: typeof readerDb.prepare }).prepare = ((sql: string, ...rest: unknown[]) => {
        const stmt = origPrepare(sql, ...(rest as []));
        if (sql.includes('WHERE up.id IN') && !mutated) {
          mutated = true;
          writerStore!.db.exec("UPDATE user_prompts SET prompt_text = 'completely unrelated'");
        }
        return stmt;
      }) as typeof readerDb.prepare;

      const readerSearch = new SessionSearch(readerDb);
      const rows = readerSearch.searchUserPrompts('release', { project: 'proj' });
      expect(rows).toHaveLength(1);
      expect(rows[0].prompt_text).toBe('ship the release');
    } finally {
      readerDb?.close();
      writerStore?.close();
      removeTree(dir, tmpdir());
    }
  });

  it('streams prompt relevance matches via iterate() with bounded top-K selection instead of materializing all rows', () => {
    seed('proj', Array.from({ length: 20 }, (_, i) => `common ${'common '.repeat(i % 5)}item ${i}`));
    const origPrepare = store.db.prepare.bind(store.db);
    let rankingUsedAll = false;
    let rankingUsedIterate = false;
    (store.db as unknown as { prepare: typeof store.db.prepare }).prepare = ((sql: string, ...rest: unknown[]) => {
      const stmt = origPrepare(sql, ...(rest as []));
      if (sql.includes('WITH scope AS MATERIALIZED')) {
        const origAll = stmt.all.bind(stmt);
        const origIter = stmt.iterate.bind(stmt);
        stmt.all = ((...args: unknown[]) => {
          rankingUsedAll = true;
          return origAll(...(args as []));
        }) as typeof stmt.all;
        stmt.iterate = ((...args: unknown[]) => {
          rankingUsedIterate = true;
          return origIter(...(args as []));
        }) as typeof stmt.iterate;
      }
      return stmt;
    }) as typeof store.db.prepare;

    const page = texts('common', { limit: 3, offset: 2 });
    expect(page).toHaveLength(3);
    expect(rankingUsedIterate).toBe(true);
    expect(rankingUsedAll).toBe(false);
  });
});
