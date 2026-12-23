import { afterAll, describe, it, expect, beforeEach, mock, spyOn } from 'bun:test';
import { ChromaUnavailableError } from '../../../src/services/worker/search/errors.js';
import * as realChromaMcpManager from '../../../src/services/sync/ChromaMcpManager.js';
import * as realLogger from '../../../src/utils/logger.js';

const realChromaMcpManagerSnapshot = { ...realChromaMcpManager };
const realLoggerSnapshot = { ...realLogger };

interface Call { tool: string; args: any }
let calls: Call[] = [];

interface CorpusDoc {
  id: string;
  project: string;
  merged_into_project?: string;
  doc_type: string;
  platform_source: string;
}

const CORPUS: CorpusDoc[] = [];
for (let i = 0; i < 1000; i++) {
  const project = i % 50 === 0 ? 'tiny' : i % 7 === 0 ? 'big-old' : 'big';
  CORPUS.push({
    id: `obs_${i}_fact_0`,
    project,
    ...(project === 'big-old' ? { merged_into_project: 'big' } : {}),
    doc_type: i % 10 === 9 ? 'session_summary' : 'observation',
    platform_source: i % 3 === 0 ? 'codex' : 'claude',
  });
}

function matches(where: any, meta: any): boolean {
  if (!where) return true;
  if (where.$and) return where.$and.every((clause: any) => matches(clause, meta));
  if (where.$or) return where.$or.some((clause: any) => matches(clause, meta));
  return Object.entries(where).every(([k, v]: [string, any]) => {
    if (v && typeof v === 'object') {
      if ('$eq' in v) return meta[k] === v.$eq;
      if ('$in' in v) return v.$in.includes(meta[k]);
      return false;
    }
    return meta[k] === v;
  });
}

function fakeQuery(args: any) {
  const n = args.n_results ?? 10;
  const queryText = String(args.query_texts?.[0] ?? '');
  const ranked = queryText.includes('tiny')
    ? [...CORPUS.filter(d => d.project === 'tiny'), ...CORPUS.filter(d => d.project !== 'tiny')]
    : CORPUS;
  const hits = ranked.filter(d => matches(args.where, d)).slice(0, n);
  const include: string[] = args.include ?? ['documents', 'metadatas', 'distances'];
  return {
    ids: [hits.map(d => d.id)],
    metadatas: include.includes('metadatas') ? [hits.map(({ id: _id, ...metadata }) => metadata)] : null,
    distances: include.includes('distances') ? [hits.map((_, i) => i * 0.001)] : null,
    documents: include.includes('documents') ? [hits.map(d => `${d.id}: ${'x'.repeat(2048)}`)] : null,
  };
}

mock.module('../../../src/services/sync/ChromaMcpManager.js', () => ({
  ChromaMcpManager: {
    getInstance: () => ({
      callTool: async (tool: string, args: any) => {
        calls.push({ tool, args });
        return tool === 'chroma_query_documents' ? fakeQuery(args) : null;
      },
    }),
  },
}));

mock.module('../../../src/utils/logger.js', () => ({
  logger: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {}, failure: () => {} },
}));

import { ChromaSync } from '../../../src/services/sync/ChromaSync.js';

afterAll(() => {
  mock.module('../../../src/services/sync/ChromaMcpManager.js', () => realChromaMcpManagerSnapshot);
  mock.module('../../../src/utils/logger.js', () => realLoggerSnapshot);
});

const queryCalls = () => calls.filter(c => c.tool === 'chroma_query_documents');

describe('ChromaSync collection initialization search budget', () => {
  it('stops waiting for cold initialization at the shared deadline without cancelling it', async () => {
    const cold = new ChromaSync('memindex');
    let finish!: () => void;
    let initialized = false;
    const initialization = new Promise<void>(resolve => { finish = resolve; })
      .then(() => { initialized = true; });
    const ensure = spyOn(cold, 'ensureCollectionExists').mockImplementation(() => initialization);
    calls = [];
    const search = cold.queryChroma('cold collection', 10, undefined, undefined, Date.now() + 50)
      .then(value => value, error => error);
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([
        search,
        new Promise(resolve => { watchdog = setTimeout(() => resolve('still waiting for initialization'), 500); }),
      ]);
      expect(outcome).toBeInstanceOf(ChromaUnavailableError);
      expect(initialized).toBe(false);
      expect(queryCalls()).toHaveLength(0);
    } finally {
      clearTimeout(watchdog);
      finish();
      await initialization;
      await search;
      ensure.mockRestore();
    }
    expect(initialized).toBe(true);
  });

  it('does not initialize a collection after the shared deadline has expired', async () => {
    const cold = new ChromaSync('memindex');
    const ensure = spyOn(cold, 'ensureCollectionExists').mockResolvedValue(undefined);
    calls = [];
    try {
      await expect(cold.queryChroma('expired search', 10, undefined, undefined, Date.now() - 1))
        .rejects.toBeInstanceOf(ChromaUnavailableError);
      expect(ensure).not.toHaveBeenCalled();
      expect(queryCalls()).toHaveLength(0);
    } finally {
      ensure.mockRestore();
    }
  });
});

const dualProject = (project: string) => ({
  $or: [{ project }, { merged_into_project: project }],
});

let sync: ChromaSync;

describe('ChromaSync.queryChroma adaptive post-filtering', () => {
  beforeEach(() => {
    calls = [];
    sync = new ChromaSync('memindex');
  });

  it('does not send a where clause to chroma for a non-selective filter', async () => {
    await sync.queryChroma('anything', 10, { project: 'big' });

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    expect(qs[0].args.n_results).toBeGreaterThan(10);
  });

  it('still returns only rows matching the filter', async () => {
    const out = await sync.queryChroma('anything', 10, { project: 'big' });

    expect(out.ids.length).toBeGreaterThan(0);
    expect(out.metadatas.every((m: any) => m.project === 'big')).toBe(true);
  });

  it('falls back to a real filtered query when the over-fetch is too sparse', async () => {
    await sync.queryChroma('anything', 100, { project: 'tiny' });

    const qs = queryCalls();
    expect(qs.length).toBe(2);
    expect(qs[0].args.where).toBeUndefined();
    expect(qs[1].args.where).toEqual({ project: 'tiny' });
  });

  it('applies every clause of an $and filter client-side', async () => {
    const out = await sync.queryChroma('anything', 10, {
      $and: [{ doc_type: 'observation' }, { project: 'big' }],
    });

    expect(out.metadatas.length).toBeGreaterThan(0);
    expect(out.metadatas.every((m: any) => m.project === 'big' && m.doc_type === 'observation')).toBe(true);
  });

  it('evaluates an $in membership clause client-side, as chroma does', async () => {
    const where = { project: { $in: ['big', 'tiny'] } };
    const out = await sync.queryChroma('anything', 20, where);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    const exact = CORPUS.filter(d => matches(where, d)).slice(0, 20).map(d => Number(d.id.split('_')[1]));
    expect(out.ids).toEqual(exact);
  });

  it('sends other operator filters straight to chroma rather than guessing', async () => {
    for (const where of [{ project: { $ne: 'big' } }, { project: { $nin: ['big'] } }]) {
      calls = [];
      await sync.queryChroma('anything', 10, where);
      const qs = queryCalls();
      expect(qs.length).toBe(1);
      expect(qs[0].args.where).toEqual(where);
    }
  });

  it('is unchanged when there is no filter at all', async () => {
    await sync.queryChroma('anything', 10);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    expect(qs[0].args.n_results).toBe(10);
  });

  it('requests only metadatas and distances on both fast and filtered fallback paths', async () => {
    await sync.queryChroma('anything', 100, { project: 'tiny' });

    const qs = queryCalls();
    expect(qs[0].args.include).toEqual(['metadatas', 'distances']);
    expect(qs[1].args.include).toEqual(['metadatas', 'distances']);
  });

  it('keeps a 10,000-candidate fallback metadata-only without truncating the budget', async () => {
    const originalLength = CORPUS.length;
    try {
      for (let i = originalLength; i < 10_000; i++) {
        CORPUS.push({ id: `obs_${i}_fact_0`, project: 'big',
          doc_type: 'observation', platform_source: 'claude' });
      }
      const out = await sync.queryChroma('large corpus', 10_000);
      const qs = queryCalls();
      expect(qs.length).toBe(1);
      expect(qs[0].args.n_results).toBe(10_000);
      expect(qs[0].args.include).toEqual(['metadatas', 'distances']);
      expect(out.ids).toEqual(CORPUS.map(d => Number(d.id.split('_')[1])));
      expect(out.metadatas.length).toBe(10_000);
      expect(out.distances.length).toBe(10_000);
      const response = fakeQuery(qs[0].args);
      expect(response.documents).toBeNull();
      const withUnusedText = fakeQuery({ ...qs[0].args,
        include: ['documents', 'metadatas', 'distances'] });
      expect(JSON.stringify(response).length).toBeLessThan(JSON.stringify(withUnusedText).length / 10);
    } finally {
      CORPUS.splice(originalLength);
    }
  });

  it('never takes the fast path for a limit of zero', async () => {
    await sync.queryChroma('anything', 0, { project: 'big' });

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toEqual({ project: 'big' });
  });
});

describe('ChromaSync.queryChroma with the dual-project $or scoping', () => {
  beforeEach(() => {
    calls = [];
    sync = new ChromaSync('memindex');
  });

  it('evaluates the $or project clause client-side, including merged projects', async () => {
    const out = await sync.queryChroma('anything', 100, dualProject('big'));

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    expect(out.ids.length).toBe(100);
    expect(out.metadatas.every((m: any) => m.project === 'big' || m.merged_into_project === 'big')).toBe(true);
    expect(out.metadatas.some((m: any) => m.project === 'big-old')).toBe(true);
    expect(out.metadatas.some((m: any) => m.project === 'tiny')).toBe(false);
  });

  it('matches what chroma returns for the same $or clause', async () => {
    const where = dualProject('big');
    const fast = await sync.queryChroma('anything', 20, where);

    const exact = CORPUS.filter(d => matches(where, d)).slice(0, 20).map(d => Number(d.id.split('_')[1]));
    expect(fast.ids).toEqual(exact);
  });

  it('handles the full SearchManager shape: doc_type AND dual-project AND platform_source', async () => {
    const where = {
      $and: [{ doc_type: 'observation' }, dualProject('big'), { platform_source: 'claude' }],
    };

    const out = await sync.queryChroma('anything', 50, where);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    expect(out.ids.length).toBe(50);
    expect(out.metadatas.every((m: any) =>
      m.doc_type === 'observation' &&
      (m.project === 'big' || m.merged_into_project === 'big') &&
      m.platform_source === 'claude'
    )).toBe(true);
  });

  it('keeps the fast path for the case-variant project scoping every search path uses (#3531)', async () => {
    const spellings = { $in: ['big', 'BIG'] };
    const where = { $or: [{ project: spellings }, { merged_into_project: spellings }] };
    const out = await sync.queryChroma('anything', 20, where);

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
    const exact = CORPUS.filter(d => matches(where, d)).slice(0, 20).map(d => Number(d.id.split('_')[1]));
    expect(out.ids).toEqual(exact);
    expect(out.metadatas.some((m: any) => m.project === 'big-old')).toBe(true);
  });

  it('falls back to chroma with the exact $or clause when the project is too small', async () => {
    await sync.queryChroma('anything', 100, dualProject('tiny'));

    const qs = queryCalls();
    expect(qs.length).toBe(2);
    expect(qs[0].args.where).toBeUndefined();
    expect(qs[1].args.where).toEqual(dualProject('tiny'));
  });

  it('sends shapes chroma itself rejects straight to chroma, so they fail as before', async () => {
    const invalidFilters = [
      { project: 'big', doc_type: 'observation' },
      { $or: [{ project: 'big' }] },
      { $and: [] },
      { project: null },
      { project: { $in: [] } },
      { project: { $in: ['big', 7] } },
      { project: { $in: 'big' } },
    ];

    for (const where of invalidFilters) {
      calls = [];
      await sync.queryChroma('anything', 10, where as Record<string, any>);
      const qs = queryCalls();
      expect(qs.length).toBe(1);
      expect(qs[0].args.where).toEqual(where);
    }
  });
});

describe('ChromaSync.queryChroma unfiltered window memo', () => {
  const memoOf = (instance: ChromaSync) =>
    (instance as unknown as { thinUnfilteredWindows: Map<string, { size: number; matches: number }> }).thinUnfilteredWindows;

  beforeEach(() => {
    calls = [];
    sync = new ChromaSync('memindex');
  });

  it('skips the same unfiltered window after it falls short', async () => {
    await sync.queryChroma('anything', 100, { project: 'tiny' });
    expect(queryCalls().length).toBe(2);

    calls = [];
    await sync.queryChroma('anything', 100, { project: 'tiny' });
    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toEqual({ project: 'tiny' });

    // A larger limit still uses the same capped 2,000-document window.
    calls = [];
    await sync.queryChroma('anything', 200, { project: 'tiny' });
    expect(queryCalls().map(call => call.args.where)).toEqual([{ project: 'tiny' }]);
  });

  it('keeps using the fast path for a filter that fills the limit', async () => {
    await sync.queryChroma('anything', 10, { project: 'big' });
    calls = [];
    await sync.queryChroma('anything', 10, { project: 'big' });

    const qs = queryCalls();
    expect(qs.length).toBe(1);
    expect(qs[0].args.where).toBeUndefined();
  });

  it('does not send a later query to the filtered fallback because another query missed', async () => {
    const where = { $and: [{ doc_type: 'observation' }, dualProject('tiny')] };
    await sync.queryChroma('anything', 10, where);
    expect(queryCalls().some(call => call.args.where)).toBe(true);

    calls = [];
    const result = await sync.queryChroma('tiny topic', 10, where);
    expect(result.ids).toEqual(Array.from({ length: 10 }, (_, i) => 50 * i));
    expect(queryCalls().map(call => call.args.where)).toEqual([undefined]);
  });

  it('tries a wider unfiltered window when the previous one fell short', async () => {
    const where = { project: 'tiny' };
    await sync.queryChroma('anything', 5, where);
    calls = [];
    await sync.queryChroma('anything', 10, where);
    expect(queryCalls()[0].args.where).toBeUndefined();
    expect(queryCalls()[0].args.n_results).toBe(200);
  });

  it('retries the fast path when a smaller limit could now be satisfied', async () => {
    await sync.queryChroma('anything', 100, { project: 'tiny' });
    calls = [];
    await sync.queryChroma('anything', 5, { project: 'tiny' });

    const qs = queryCalls();
    expect(qs[0].args.where).toBeUndefined();
  });

  it('forgets a filter once the fast path fills the limit for it again', async () => {
    await sync.queryChroma('anything', 100, { project: 'tiny' });
    expect(memoOf(sync).get(JSON.stringify(['anything', { project: 'tiny' }]))).toEqual({ size: 2000, matches: 20 });

    calls = [];
    const out = await sync.queryChroma('anything', 1, { project: 'tiny' });

    expect(queryCalls().length).toBe(1);
    expect(out.ids).toEqual([0]);
    expect(memoOf(sync).size).toBe(0);
  });

  it('clears the memo when it reaches its cap instead of growing without bound', async () => {
    for (let i = 0; i < 256; i++) {
      await sync.queryChroma('anything', 1, { project: `absent-${i}` });
    }
    expect(memoOf(sync).size).toBe(256);

    await sync.queryChroma('anything', 1, { project: 'absent-256' });

    expect(memoOf(sync).size).toBe(1);
    expect(memoOf(sync).has(JSON.stringify(['anything', { project: 'absent-256' }]))).toBe(true);
  });
});
