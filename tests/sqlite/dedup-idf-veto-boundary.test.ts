import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { backfillProjectDedup, sweepProjectCandidates } from '../../src/services/sqlite/dedup-store.js';

const CFG = { cosineThreshold: 0.8, idfVetoDf: 3, minSharedTokens: 2, maxScan: 2000, maxBackfillRows: 50000 };

describe('dedup IDF-veto boundary (#3038)', () => {
  let store: any;
  beforeEach(() => { store = new SessionStore(':memory:'); });
  afterEach(() => store.close());

  function seed(titles: string[], project = 'p') {
    const id = store.createSDKSession(`c-${project}`, project, 'prompt');
    store.updateMemorySessionId(id, `m-${project}`);
    let t = Date.now();
    for (const title of titles) {
      store.storeObservation(`m-${project}`, project, { type: 'discovery', title, subtitle: null, facts: [], narrative: `n-${title}`, concepts: [], files_read: [], files_modified: [] }, 1, 0, t++);
    }
  }
  const candCount = () => (store.db.prepare('SELECT COUNT(*) c FROM observation_dedup_candidates').get() as any).c;

  it('vetoes a pair whose only distinguisher sits at exactly idfVetoDf records', () => {
    seed([
      'sa sb sc sd se xa',
      'sa sb sc sd se xb',
      'sa sb sc sd se',
      'xa pone ptwo',
      'xa qone qtwo',
      'xb rone rtwo',
      'xb tone ttwo',
    ]);
    backfillProjectDedup(store.db, 'p');

    const df = (token: string) => (store.db.prepare('SELECT df FROM token_df WHERE project = ? AND token = ?').get('p', token) as any)?.df ?? 0;
    expect(df('xa')).toBe(CFG.idfVetoDf);
    expect(df('xb')).toBe(CFG.idfVetoDf);
    expect(df('sa')).toBe(CFG.idfVetoDf);

    const persisted = sweepProjectCandidates(store.db, 'p', CFG);

    expect(persisted).toBe(0);
    expect(candCount()).toBe(0);
  });
});
