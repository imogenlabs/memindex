// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'bun:test';
import { ObservationEmbeddingLoop } from '../../../src/server/embeddings/observation-embedding-loop.js';
import type { TextEmbedder } from '../../../src/server/embeddings/local-embedder.js';
import type { PostgresQueryable } from '../../../src/storage/postgres/utils.js';

function database(onRead?: () => void) {
  let writes = 0;
  const client = { async query(sql: string) {
    if (sql.includes('to_regclass')) return { rows: [{ present: true }] };
    if (sql.includes('WITH missing')) {
      onRead?.();
      return { rows: ['first', 'second'].map(id => ({ id, content: id, content_hash: id })) };
    }
    if (sql.includes('INSERT INTO observation_embeddings')) { writes++; return { rows: [] }; }
    throw new Error(`Unexpected embedding query: ${sql}`);
  } } as PostgresQueryable;
  return { client, writes: () => writes };
}

describe('hosted embedding loop cancellation', () => {
  it('does not start inference after stop arrives during the pending-note read', async () => {
    let loop!: ObservationEmbeddingLoop;
    let calls = 0;
    const db = database(() => { void loop.stop(); });
    loop = new ObservationEmbeddingLoop(db.client, { getEmbedder: async () => async texts => { calls++; return texts.map(() => [1, 0]); } });
    expect(await loop.runOnce()).toBe(0);
    expect(calls).toBe(0);
    expect(db.writes()).toBe(0);
  });

  it('does not retry a batch that failed after stop was requested', async () => {
    let loop!: ObservationEmbeddingLoop;
    let calls = 0;
    const db = database();
    loop = new ObservationEmbeddingLoop(db.client, { getEmbedder: async () => async () => {
      calls++;
      void loop.stop();
      throw new Error('inference interrupted');
    } });
    expect(await loop.runOnce()).toBe(0);
    expect(calls).toBe(1);
    expect(db.writes()).toBe(0);
  });

  it('stops between individual row retries without writing a partial batch', async () => {
    let loop!: ObservationEmbeddingLoop;
    const calls: string[][] = [];
    const db = database();
    const embed: TextEmbedder = async texts => {
      calls.push(texts);
      if (texts.length > 1) throw new Error('batch failed');
      void loop.stop();
      return [[1, 0]];
    };
    loop = new ObservationEmbeddingLoop(db.client, { getEmbedder: async () => embed });
    expect(await loop.runOnce()).toBe(0);
    expect(calls).toEqual([['first', 'second'], ['first']]);
    expect(db.writes()).toBe(0);
  });

  it('retains row-by-row recovery when no stop was requested', async () => {
    const db = database();
    const calls: string[][] = [];
    const loop = new ObservationEmbeddingLoop(db.client, { getEmbedder: async () => async texts => {
      calls.push(texts);
      if (texts.length > 1) throw new Error('batch failed');
      return [[1, 0]];
    } });
    expect(await loop.runOnce()).toBe(2);
    expect(calls).toEqual([['first', 'second'], ['first'], ['second']]);
    expect(db.writes()).toBe(1);
  });
});
