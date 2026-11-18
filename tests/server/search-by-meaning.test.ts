import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import pg from 'pg';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories } from '../../src/storage/postgres/index.js';
import { hasObservationEmbeddings } from '../../src/storage/postgres/schema.js';
import { PostgresObservationRepository } from '../../src/storage/postgres/observations.js';
import { ObservationEmbeddingLoop } from '../../src/server/embeddings/observation-embedding-loop.js';
import { setTextEmbedderForTesting, type TextEmbedder } from '../../src/server/embeddings/local-embedder.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../sdk/pg-isolation.js';

const DATABASE_URL = process.env.MEMINDEX_TEST_POSTGRES_URL;

// A stand-in for the model: texts about the same thing get the same direction,
// whatever words they use. That is the property search by meaning relies on.
const TOPICS: Array<[RegExp, number]> = [
  [/sign in|log ?in|password|credential/i, 0],
  [/backup|nas|snapshot|restore/i, 1],
  [/invoice|billing|payment/i, 2],
];
function topicVector(text: string): number[] {
  const vector = new Array(384).fill(0);
  const topic = TOPICS.find(([pattern]) => pattern.test(text));
  vector[topic ? topic[1] : 383] = 1;
  return vector;
}
const fakeEmbedder: TextEmbedder = async texts => texts.map(topicVector);

describe.skipIf(!DATABASE_URL)('missing observation vectors', () => {
  let schema: string;
  let pool: pg.Pool;
  let teamId: string;
  let projectId: string;

  beforeAll(async () => {
    schema = await createIsolatedSchema(DATABASE_URL!, 'missing_vectors');
    pool = poolForSchema(DATABASE_URL!, schema);
    await bootstrapServerPostgresSchema(pool);
    const repos = createPostgresStorageRepositories(pool);
    teamId = (await repos.teams.create({ name: 'team' })).id;
    projectId = (await repos.projects.create({ teamId, name: 'project' })).id;
  }, 60_000);

  beforeEach(async () => {
    await pool.query('DELETE FROM observations');
  });

  afterAll(async () => {
    await pool?.end();
    if (schema) await dropSchema(DATABASE_URL!, schema);
  });

  const addNotes = (ids: string[]) => pool.query(
    `INSERT INTO observations (id, project_id, team_id, kind, content)
     SELECT id, $1, $2, 'observation', 'Note ' || id FROM unnest($3::text[]) AS notes(id)`,
    [projectId, teamId, ids],
  );
  const storedIds = async () => (await pool.query(
    'SELECT observation_id FROM observation_embeddings ORDER BY observation_id',
  )).rows.map(row => row.observation_id);

  it('loads the selected missing notes with their content and hash, one batch at a time', async () => {
    await addNotes(['a', 'b', 'c', 'd', 'e']);
    await new ObservationEmbeddingLoop(pool, { getEmbedder: async () => fakeEmbedder }).runOnce();
    await pool.query(`DELETE FROM observation_embeddings WHERE observation_id IN ('b', 'd', 'e')`);
    const texts: string[][] = [];
    const loop = new ObservationEmbeddingLoop(pool, {
      batchSize: 2,
      getEmbedder: async () => async notes => { texts.push(notes); return fakeEmbedder(notes); },
    });
    expect(await loop.runOnce()).toBe(2);
    expect(texts).toEqual([['Note b', 'Note d']]);
    expect(await storedIds()).toEqual(['a', 'b', 'c', 'd']);
    expect(await loop.runOnce()).toBe(1);
    expect(texts[1]).toEqual(['Note e']);
    const hashes = await pool.query(
      `SELECT bool_and(content_hash = md5(content)) AS current
       FROM observation_embeddings JOIN observations ON observation_id = id`,
    );
    expect(hashes.rows[0].current).toBe(true);
  });

  it('picks up a note added before every other note on the next call', async () => {
    await addNotes(['b', 'd', 'f']);
    const loop = new ObservationEmbeddingLoop(pool, { batchSize: 1, getEmbedder: async () => fakeEmbedder });
    expect(await loop.runOnce()).toBe(1);
    expect(await storedIds()).toEqual(['b']);
    await addNotes(['a']);
    expect(await loop.runOnce()).toBe(1);
    expect(await storedIds()).toEqual(['a', 'b']);
  });

  it('skips a failed note and still checks stale notes', async () => {
    await addNotes(['a', 'b']);
    const attempted: string[] = [];
    const embed: TextEmbedder = async texts => {
      attempted.push(...texts);
      if (texts.includes('Note a')) throw new Error('bad note');
      return fakeEmbedder(texts);
    };
    const loop = new ObservationEmbeddingLoop(pool, { batchSize: 1, getEmbedder: async () => embed });
    expect(await loop.runOnce()).toBe(0);
    expect(await loop.runOnce()).toBe(1);
    await pool.query(`UPDATE observations SET content = 'Edited b' WHERE id = 'b'`);
    expect(await loop.runOnce()).toBe(1);
    expect(await loop.runOnce()).toBe(0);
    expect(attempted).toEqual(['Note a', 'Note a', 'Note b', 'Edited b']);
    expect(await storedIds()).toEqual(['b']);
  });
});

describe('hosted search by meaning', () => {
  if (!DATABASE_URL) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  let schema: string;
  let pool: pg.Pool;
  let teamId: string;
  let projectId: string;
  let otherProjectId: string;
  let loginNote: string;
  let backupNote: string;

  beforeAll(async () => {
    schema = await createIsolatedSchema(DATABASE_URL!, 'meaning');
    pool = poolForSchema(DATABASE_URL!, schema);
    await bootstrapServerPostgresSchema(pool);
    const repos = createPostgresStorageRepositories(pool);
    const team = await repos.teams.create({ name: 'team' });
    teamId = team.id;
    projectId = (await repos.projects.create({ teamId, name: 'own' })).id;
    otherProjectId = (await repos.projects.create({ teamId, name: 'other' })).id;
    loginNote = (await repos.observations.create({ teamId, projectId, kind: 'observation', content: 'The login page rejected valid passwords after the session cookie change.' })).id;
    backupNote = (await repos.observations.create({ teamId, projectId, kind: 'observation', content: 'Nightly backups now go to the NAS instead of the cloud bucket.' })).id;
    await repos.observations.create({ teamId, projectId: otherProjectId, kind: 'observation', content: 'Another project: users were locked out because their password expired.' });
    setTextEmbedderForTesting(fakeEmbedder);
    expect(await new ObservationEmbeddingLoop(pool, { getEmbedder: async () => fakeEmbedder }).runOnce()).toBe(3);
  }, 60_000);

  afterEach(() => setTextEmbedderForTesting(fakeEmbedder));

  afterAll(async () => {
    setTextEmbedderForTesting(undefined);
    await pool?.end();
    if (schema) await dropSchema(DATABASE_URL!, schema);
  });

  const search = (query: string, extra: Record<string, unknown> = {}) =>
    new PostgresObservationRepository(pool).search({ projectId, teamId, query, ...extra });

  it('sets the database up for vectors when pgvector is installed', async () => {
    expect(await hasObservationEmbeddings(pool)).toBe(true);
  });

  it('finds a note by meaning when the search shares none of its words', async () => {
    expect((await search('cannot sign in', { queryEmbedding: null })).map(o => o.id)).toEqual([]);
    expect((await search('cannot sign in')).map(o => o.id)).toEqual([loginNote]);
    expect((await search('where do snapshots get restored from')).map(o => o.id)).toEqual([backupNote]);
  });

  it('still finds notes by their words, and does not return notes unrelated in meaning', async () => {
    expect((await search('cookie')).map(o => o.id)).toEqual([loginNote]);
    expect((await search('unpaid invoice')).map(o => o.id)).toEqual([]);
  });

  it('keeps another project\'s notes out, by meaning as well as by words', async () => {
    const ids = (await search('password expired')).map(o => o.id);
    expect(ids).toEqual([loginNote]);
  });

  it('applies the other filters to the meaning results too', async () => {
    expect(await search('cannot sign in', { summary: true })).toEqual([]);
  });

  it('falls back to word search when no embedder is available', async () => {
    setTextEmbedderForTesting(null);
    expect((await search('cannot sign in')).map(o => o.id)).toEqual([]);
    expect((await search('cookie')).map(o => o.id)).toEqual([loginNote]);
  });

  it('embeds new notes, embeds edited notes again, and skips a note it cannot embed', async () => {
    const repos = createPostgresStorageRepositories(pool);
    const fresh = await repos.observations.create({ teamId, projectId, kind: 'observation', content: 'The payment page timed out.' });
    const broken = await repos.observations.create({ teamId, projectId, kind: 'observation', content: 'POISON note the model chokes on' });
    const choking: TextEmbedder = async texts => {
      if (texts.some(text => text.startsWith('POISON'))) throw new Error('model failed');
      return texts.map(topicVector);
    };
    const loop = new ObservationEmbeddingLoop(pool, { getEmbedder: async () => choking });
    expect(await loop.runOnce()).toBe(1);
    expect(await loop.runOnce()).toBe(0);
    expect((await search('billing problem')).map(o => o.id)).toEqual([fresh.id]);

    await pool.query(`UPDATE observations SET content = 'The billing page now asks to sign in again.' WHERE id = $1`, [fresh.id]);
    expect(await loop.runOnce()).toBe(1);
    const stored = await pool.query(`SELECT content_hash = md5('The billing page now asks to sign in again.') AS current FROM observation_embeddings WHERE observation_id = $1`, [fresh.id]);
    expect(stored.rows[0].current).toBe(true);
    await pool.query('DELETE FROM observations WHERE id = ANY($1::text[])', [[fresh.id, broken.id]]);
  });

  it('embeds a note saved after every note already has a vector, wherever its id sorts', async () => {
    const loop = new ObservationEmbeddingLoop(pool, { getEmbedder: async () => fakeEmbedder });
    while (await loop.runOnce() > 0) { /* finish the pass */ }
    await pool.query(
      `INSERT INTO observations (id, project_id, team_id, kind, content) VALUES ('0000-first', $1, $2, 'observation', 'Snapshot restore works again.')`,
      [projectId, teamId],
    );
    expect(await loop.runOnce()).toBe(1);
    expect((await search('bring files back from a restore point')).map(o => o.id)).toContain('0000-first');
    await pool.query(`DELETE FROM observations WHERE id = '0000-first'`);
  });

  it('checks for changed text one slice at a time and still reaches every note', async () => {
    const loop = new ObservationEmbeddingLoop(pool, { getEmbedder: async () => fakeEmbedder, staleSliceSize: 1 });
    while (await loop.runOnce() > 0) { /* finish the pass */ }
    await pool.query(`UPDATE observation_embeddings SET model = 'an-older-model' WHERE observation_id = ANY($1::text[])`, [[loginNote, backupNote]]);
    const notes = (await pool.query('SELECT count(*)::int AS n FROM observations')).rows[0].n;
    const counts: number[] = [];
    for (let call = 0; call <= notes; call++) counts.push(await loop.runOnce());
    // One note is checked per call, so the two stale vectors are redone on two separate calls.
    expect(Math.max(...counts)).toBe(1);
    expect(counts.reduce((sum, n) => sum + n, 0)).toBe(2);
    const stored = await pool.query('SELECT count(*)::int AS n FROM observation_embeddings WHERE model = $1', ['an-older-model']);
    expect(stored.rows[0].n).toBe(0);
  });

  it('removes a note\'s vector when the note is deleted', async () => {
    const repos = createPostgresStorageRepositories(pool);
    const gone = await repos.observations.create({ teamId, projectId, kind: 'observation', content: 'Restore drill passed.' });
    await new ObservationEmbeddingLoop(pool, { getEmbedder: async () => fakeEmbedder }).runOnce();
    await pool.query('DELETE FROM observations WHERE id = $1', [gone.id]);
    const left = await pool.query('SELECT count(*)::int AS n FROM observation_embeddings WHERE observation_id = $1', [gone.id]);
    expect(left.rows[0].n).toBe(0);
  });
});
