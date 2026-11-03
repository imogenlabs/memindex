import { Database } from 'bun:sqlite';
import { mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { logger } from '../../../utils/logger.js';
import { resolveDataDir } from '../../../shared/paths.js';
import { ChromaUnavailableError } from '../../worker/search/errors.js';
import { EMBEDDING_DIMENSIONS, embedTexts, isEmbedderAvailable } from './embedder.js';
import { buildWhere } from './where.js';

const SCHEMA_VERSION = 1;
const SCALE = 127;
const WRITE_BATCH = 8;
const SCAN_SLICE = 40_000;

type Metadata = Record<string, string | number>;

interface QueryArgs {
  collection_name: string;
  query_texts: string[];
  n_results?: number;
  where?: unknown;
  include?: string[];
}

interface WriteArgs {
  collection_name: string;
  ids: string[];
  documents?: string[];
  metadatas?: Metadata[];
}

interface GetArgs {
  collection_name: string;
  ids?: string[];
  where?: unknown;
  limit?: number;
  offset?: number;
  include?: string[];
}

export function vectorDbPath(): string {
  return join(resolveDataDir(), 'vectors.db');
}

function quantize(vector: Float32Array): Int8Array {
  const out = new Int8Array(vector.length);
  for (let i = 0; i < vector.length; i++) {
    out[i] = Math.max(-SCALE, Math.min(SCALE, Math.round(vector[i] * SCALE)));
  }
  return out;
}

function columnsOf(metadata: Metadata) {
  const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
  const number = (value: unknown) => (typeof value === 'number' ? value : null);
  return {
    sqliteId: number(metadata.sqlite_id),
    docType: text(metadata.doc_type),
    project: text(metadata.project),
    mergedIntoProject: text(metadata.merged_into_project),
    platformSource: text(metadata.platform_source),
    createdAt: number(metadata.created_at_epoch),
  };
}

export class NativeVectorStore {
  private db: Database | null = null;
  private warnedNotReady = false;

  constructor(private readonly path: string = vectorDbPath()) {}

  private open(): Database {
    if (this.db) return this.db;
    mkdirSync(dirname(this.path), { recursive: true });
    const db = new Database(this.path, { create: true });
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(`
      CREATE TABLE IF NOT EXISTS vec_collections (
        name TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vec_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vec_docs (
        rowid INTEGER PRIMARY KEY,
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        sqlite_id INTEGER,
        doc_type TEXT,
        project TEXT,
        merged_into_project TEXT,
        platform_source TEXT,
        created_at_epoch INTEGER,
        meta TEXT NOT NULL,
        vec BLOB NOT NULL,
        UNIQUE (collection, id)
      );
      CREATE INDEX IF NOT EXISTS vec_docs_sqlite_id ON vec_docs (collection, sqlite_id);
      CREATE INDEX IF NOT EXISTS vec_docs_project ON vec_docs (collection, project);
    `);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    this.db = db;
    return db;
  }

  markReady(collection: string): void {
    this.open().query("INSERT OR REPLACE INTO vec_meta (key, value) VALUES (?, '1')").run(`ready:${collection}`);
  }

  private isReady(collection: string): boolean {
    return this.open().query('SELECT 1 FROM vec_meta WHERE key = ?').get(`ready:${collection}`) !== null;
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }

  async probe(collection: string): Promise<{ collections: number; ready: boolean }> {
    this.open();
    const embedded = await embedTexts(['ping'], { urgent: true });
    const vector = embedded?.[0];
    if (!vector) throw new ChromaUnavailableError('The search-by-meaning model is not available yet');
    await this.searchVectors(collection, undefined, vector, 1);
    return { collections: this.listCollections().length, ready: this.isReady(collection) };
  }

  async isHealthy(): Promise<boolean> {
    this.open();
    return isEmbedderAvailable();
  }

  async call(tool: string, args: Record<string, unknown>): Promise<unknown> {
    switch (tool) {
      case 'chroma_create_collection': return this.createCollection(args.collection_name as string);
      case 'chroma_delete_collection': return this.deleteCollection(args.collection_name as string);
      case 'chroma_list_collections': return this.listCollections();
      case 'chroma_get_collection_count': return this.count(args.collection_name as string);
      case 'chroma_add_documents':
      case 'chroma_update_documents': return this.write(tool === 'chroma_add_documents', args as unknown as WriteArgs);
      case 'chroma_get_documents': return this.get(args as unknown as GetArgs);
      case 'chroma_delete_documents': return this.deleteDocuments(args.collection_name as string, args.ids as string[]);
      case 'chroma_query_documents': return this.query(args as unknown as QueryArgs);
      default: throw new Error(`The built-in search does not support ${tool}`);
    }
  }

  private createCollection(name: string): string {
    this.open().query('INSERT OR IGNORE INTO vec_collections (name, created_at) VALUES (?, ?)').run(name, Date.now());
    return name;
  }

  private deleteCollection(name: string): string {
    const db = this.open();
    db.transaction(() => {
      db.query('DELETE FROM vec_docs WHERE collection = ?').run(name);
      db.query('DELETE FROM vec_collections WHERE name = ?').run(name);
      db.query('DELETE FROM vec_meta WHERE key = ?').run(`ready:${name}`);
    })();
    return name;
  }

  private listCollections(): string[] {
    return (this.open().query('SELECT name FROM vec_collections ORDER BY name').all() as Array<{ name: string }>)
      .map(row => row.name);
  }

  private count(collection: string): number {
    const row = this.open().query('SELECT COUNT(*) AS n FROM vec_docs WHERE collection = ?').get(collection) as { n: number };
    return row.n;
  }

  private async write(isAdd: boolean, args: WriteArgs): Promise<{ written: number }> {
    const db = this.open();
    const { collection_name: collection, ids, documents, metadatas } = args;
    if (documents && documents.length !== ids.length) throw new Error('ids and documents must be the same length');
    if (metadatas && metadatas.length !== ids.length) throw new Error('ids and metadatas must be the same length');
    if (isAdd && !documents) throw new Error('documents are required to add');

    if (!documents) return { written: this.mergeMetadata(collection, ids, metadatas ?? []) };

    let written = 0;
    const unreadable: string[] = [];
    for (let start = 0; start < ids.length; start += WRITE_BATCH) {
      const slice = ids.slice(start, start + WRITE_BATCH);
      const vectors = await embedTexts(documents.slice(start, start + WRITE_BATCH));
      if (!vectors) throw new ChromaUnavailableError('The search-by-meaning model is not available yet');
      if (vectors.every(vector => vector === null)) throw new Error('The search model could not read these notes');
      const upsert = db.query(`
        INSERT INTO vec_docs (collection, id, sqlite_id, doc_type, project, merged_into_project,
          platform_source, created_at_epoch, meta, vec)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (collection, id) DO UPDATE SET
          sqlite_id = excluded.sqlite_id, doc_type = excluded.doc_type, project = excluded.project,
          merged_into_project = excluded.merged_into_project, platform_source = excluded.platform_source,
          created_at_epoch = excluded.created_at_epoch, meta = excluded.meta, vec = excluded.vec
      `);
      const read = db.query('SELECT meta FROM vec_docs WHERE collection = ? AND id = ?');
      db.transaction(() => {
        slice.forEach((id, offset) => {
          const vector = vectors[offset];
          if (!vector) {
            unreadable.push(id);
            return;
          }
          const supplied = metadatas?.[start + offset];
          const previous = read.get(collection, id) as { meta: string } | null;
          const metadata: Metadata = supplied ?? (previous ? JSON.parse(previous.meta) : {});
          const c = columnsOf(metadata);
          upsert.run(collection, id, c.sqliteId, c.docType, c.project, c.mergedIntoProject,
            c.platformSource, c.createdAt, JSON.stringify(metadata), new Uint8Array(quantize(vector).buffer));
          written++;
        });
      })();
    }
    if (unreadable.length > 0) {
      throw new Error(`The search model could not read ${unreadable.length} of ${ids.length} notes (${unreadable.slice(0, 3).join(', ')}); the rest were saved`);
    }
    return { written };
  }

  private mergeMetadata(collection: string, ids: string[], metadatas: Metadata[]): number {
    const db = this.open();
    const read = db.query('SELECT meta FROM vec_docs WHERE collection = ? AND id = ?');
    const update = db.query(`
      UPDATE vec_docs SET sqlite_id = ?, doc_type = ?, project = ?, merged_into_project = ?,
        platform_source = ?, created_at_epoch = ?, meta = ?
      WHERE collection = ? AND id = ?
    `);
    let changed = 0;
    db.transaction(() => {
      ids.forEach((id, index) => {
        const previous = read.get(collection, id) as { meta: string } | null;
        if (!previous) return;
        const metadata: Metadata = { ...JSON.parse(previous.meta), ...(metadatas[index] ?? {}) };
        const c = columnsOf(metadata);
        update.run(c.sqliteId, c.docType, c.project, c.mergedIntoProject, c.platformSource, c.createdAt,
          JSON.stringify(metadata), collection, id);
        changed++;
      });
    })();
    return changed;
  }

  private get(args: GetArgs): { ids: string[]; metadatas: Metadata[] | null; documents: null } {
    const db = this.open();
    const where = buildWhere(args.where);
    const clauses = ['collection = ?', where.sql];
    const params: Array<string | number | null> = [args.collection_name, ...where.params];
    if (args.ids) {
      if (args.ids.length === 0) return { ids: [], metadatas: [], documents: null };
      clauses.push(`id IN (${args.ids.map(() => '?').join(', ')})`);
      params.push(...args.ids);
    }
    const limit = args.limit ?? -1;
    const rows = db.query(
      `SELECT id, meta FROM vec_docs WHERE ${clauses.join(' AND ')} ORDER BY rowid LIMIT ? OFFSET ?`,
    ).all(...params, limit, args.offset ?? 0) as Array<{ id: string; meta: string }>;
    const wantsMetadata = args.include?.includes('metadatas') ?? false;
    return {
      ids: rows.map(row => row.id),
      metadatas: wantsMetadata ? rows.map(row => JSON.parse(row.meta) as Metadata) : null,
      documents: null,
    };
  }

  private deleteDocuments(collection: string, ids: string[]): { deleted: number } {
    const db = this.open();
    let deleted = 0;
    db.transaction(() => {
      const remove = db.query('DELETE FROM vec_docs WHERE collection = ? AND id = ?');
      for (const id of ids) deleted += remove.run(collection, id).changes;
    })();
    return { deleted };
  }

  private async nearest(collection: string, filter: unknown, probe: Int8Array, limit: number) {
    const where = buildWhere(filter);
    const best: Array<{ rowid: number; score: number }> = [];
    const scan = this.open().prepare(`SELECT rowid, vec FROM vec_docs WHERE collection = ? AND ${where.sql}`);
    try {
      let scanned = 0;
      for (const row of scan.iterate(collection, ...where.params) as Iterable<{ rowid: number; vec: Uint8Array }>) {
        if (++scanned % SCAN_SLICE === 0) await new Promise(resolve => setImmediate(resolve));
        const stored = new Int8Array(row.vec.buffer, row.vec.byteOffset, EMBEDDING_DIMENSIONS);
        let a = 0;
        let b = 0;
        let c = 0;
        let d = 0;
        for (let i = 0; i < EMBEDDING_DIMENSIONS; i += 4) {
          a += stored[i] * probe[i];
          b += stored[i + 1] * probe[i + 1];
          c += stored[i + 2] * probe[i + 2];
          d += stored[i + 3] * probe[i + 3];
        }
        const dot = a + b + c + d;
        if (best.length === limit && dot <= best[best.length - 1].score) continue;
        let low = 0;
        let high = best.length;
        while (low < high) {
          const mid = (low + high) >> 1;
          if (best[mid].score >= dot) low = mid + 1; else high = mid;
        }
        best.splice(low, 0, { rowid: row.rowid, score: dot });
        if (best.length > limit) best.pop();
      }
    } finally {
      scan.finalize();
    }
    return best;
  }

  private async query(args: QueryArgs) {
    const limit = Math.max(1, Math.floor(args.n_results ?? 10));
    if (!this.isReady(args.collection_name)) {
      if (!this.warnedNotReady) {
        this.warnedNotReady = true;
        logger.info('CHROMA_SYNC', 'Search by meaning is still building its index; searching by word until that finishes');
      }
      return { ids: [[]], documents: [[]], metadatas: [[]], distances: [[]] };
    }
    const embedded = await embedTexts([args.query_texts[0] ?? ''], { urgent: true });
    if (!embedded) throw new ChromaUnavailableError('The search-by-meaning model is not available yet');
    const queryVector = embedded[0];
    if (!queryVector) return { ids: [[]], documents: [[]], metadatas: [[]], distances: [[]] };

    return this.searchVectors(args.collection_name, args.where, queryVector, limit);
  }

  private async searchVectors(collection: string, filter: unknown, queryVector: Float32Array, limit: number) {
    const db = this.open();
    const best = await this.nearest(collection, filter, quantize(queryVector), limit);

    const found = new Map<number, { id: string; meta: string }>();
    for (let start = 0; start < best.length; start += 500) {
      const chunk = best.slice(start, start + 500);
      const rows = db.query(
        `SELECT rowid, id, meta FROM vec_docs WHERE rowid IN (${chunk.map(() => '?').join(', ')})`,
      ).all(...chunk.map(hit => hit.rowid)) as Array<{ rowid: number; id: string; meta: string }>;
      for (const row of rows) found.set(row.rowid, row);
    }
    const hits = best.filter(hit => found.has(hit.rowid));
    return {
      ids: [hits.map(hit => found.get(hit.rowid)!.id)],
      documents: [hits.map(() => null)],
      metadatas: [hits.map(hit => JSON.parse(found.get(hit.rowid)!.meta) as Metadata)],
      distances: [hits.map(hit => Math.max(0, 2 - (2 * hit.score) / (SCALE * SCALE)))],
    };
  }
}
