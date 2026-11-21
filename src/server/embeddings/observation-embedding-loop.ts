import { logger } from '../../utils/logger.js';
import type { PostgresQueryable } from '../../storage/postgres/utils.js';
import { hasObservationEmbeddings } from '../../storage/postgres/schema.js';
import { toVectorLiteral } from '../../storage/postgres/observations.js';
import { EMBEDDING_MODEL_ID, getTextEmbedder, type TextEmbedder } from './local-embedder.js';

// Gives every note a vector: new notes as they arrive, and the notes that were
// there before search by meaning existed. One mechanism for both, so a restart
// simply carries on. A note whose text or model changed is embedded again.

/** The model reads about 256 tokens; this keeps the start of the note, where its title and gist are. */
const MAX_EMBEDDED_CHARS = 1_200;
/**
 * The model's working memory grows with batch size times note length. With
 * full-length notes, 32 at a time took the server past 1 GB and it was killed
 * over and over on the hosted box; 8 at a time stays near 370 MB.
 */
const DEFAULT_BATCH_SIZE = 8;
const RETRY_FAILED_NOTE_AFTER_MS = 60 * 60 * 1000;
/** How many notes one call checks for changed text (about 0.25 s on the hosted box). */
const DEFAULT_STALE_SLICE_SIZE = 500;

export interface ObservationEmbeddingLoopOptions {
  batchSize?: number;
  busyPauseMs?: number;
  idlePauseMs?: number;
  staleSliceSize?: number;
  getEmbedder?: () => Promise<TextEmbedder | null>;
}

interface PendingNote {
  id: string;
  content: string;
  content_hash: string;
}

export class ObservationEmbeddingLoop {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private stopped = true;
  private stopController = new AbortController();
  private readonly failedUntil = new Map<string, number>();
  private staleCursor = '';
  private readonly batchSize: number;
  private readonly busyPauseMs: number;
  private readonly idlePauseMs: number;
  private readonly staleSliceSize: number;
  private readonly getEmbedder: () => Promise<TextEmbedder | null>;

  constructor(private readonly client: PostgresQueryable, options: ObservationEmbeddingLoopOptions = {}) {
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.busyPauseMs = options.busyPauseMs ?? 50;
    this.idlePauseMs = options.idlePauseMs ?? 30_000;
    this.staleSliceSize = options.staleSliceSize ?? DEFAULT_STALE_SLICE_SIZE;
    this.getEmbedder = options.getEmbedder ?? getTextEmbedder;
  }

  start(): void {
    if (!this.stopped) return;
    if (this.stopController.signal.aborted) this.stopController = new AbortController();
    this.stopped = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopController.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.runOnce()
        .catch(error => {
          logger.warn('SYSTEM', 'Embedding notes failed; trying again shortly', {},
            error instanceof Error ? error : new Error(String(error)));
          return 0;
        })
        .then(embedded => this.schedule(embedded > 0 ? this.busyPauseMs : this.idlePauseMs));
    }, delayMs);
    this.timer.unref?.();
  }

  /** Embeds one batch. Returns how many notes got a vector. */
  async runOnce(): Promise<number> {
    const signal = this.stopController.signal;
    if (signal.aborted) return 0;
    if (!(await hasObservationEmbeddings(this.client))) return 0;
    if (signal.aborted) return 0;
    const embed = await this.getEmbedder();
    if (signal.aborted || !embed) return 0;

    const pending = await this.pendingNotes();
    if (signal.aborted || pending.length === 0) return 0;

    const texts = pending.map(note => note.content.slice(0, MAX_EMBEDDED_CHARS));
    let vectors: Array<number[] | null>;
    try {
      vectors = await embed(texts);
    } catch {
      if (signal.aborted) return 0;
      // One bad note must not hold back the rest: embed them one by one.
      vectors = [];
      for (const text of texts) {
        if (signal.aborted) return 0;
        try {
          vectors.push((await embed([text]))[0] ?? null);
        } catch {
          vectors.push(null);
        }
      }
    }
    if (signal.aborted) return 0;

    const ids: string[] = [];
    const literals: string[] = [];
    const hashes: string[] = [];
    pending.forEach((note, index) => {
      const vector = vectors[index];
      if (!vector) {
        this.failedUntil.set(note.id, Date.now() + RETRY_FAILED_NOTE_AFTER_MS);
        logger.warn('SYSTEM', 'A note could not be embedded; it is retried later', { observationId: note.id });
        return;
      }
      ids.push(note.id);
      literals.push(toVectorLiteral(vector));
      hashes.push(note.content_hash);
    });
    if (ids.length === 0) return 0;

    // Joined to observations so a note deleted meanwhile is skipped, not an error.
    // The hash is the one that was embedded, so a note edited meanwhile is picked up again.
    await this.client.query(
      `
        INSERT INTO observation_embeddings (observation_id, embedding, model, content_hash)
        SELECT pending.id, pending.embedding::public.vector, $4, pending.content_hash
        FROM unnest($1::text[], $2::text[], $3::text[]) AS pending(id, embedding, content_hash)
        INNER JOIN observations ON observations.id = pending.id
        ON CONFLICT (observation_id) DO UPDATE SET
          embedding = excluded.embedding,
          model = excluded.model,
          content_hash = excluded.content_hash,
          created_at = now()
      `,
      [ids, literals, hashes, EMBEDDING_MODEL_ID],
    );
    return ids.length;
  }

  private async pendingNotes(): Promise<PendingNote[]> {
    const now = Date.now();
    for (const [id, until] of this.failedUntil) if (until <= now) this.failedUntil.delete(id);
    const skip = [...this.failedUntil.keys()];
    const missing = await this.missingNotes(skip);
    if (missing.length > 0) return missing;
    return this.staleNotes(skip);
  }

  /**
   * Notes with no vector at all: new notes and the backfill. The ids are chosen
   * first, from the two primary keys alone, and only those notes' text is read.
   * Reading text inside the anti-join fetched every earlier note's text to fill
   * a batch: 7 to 15 s on 163,000 hosted notes, past the statement time limit
   * about ten times an hour. Choosing ids first took 1.0 to 1.4 s (17 Nov 2026).
   */
  private async missingNotes(skip: string[]): Promise<PendingNote[]> {
    const missing = await this.client.query<PendingNote>(
      `
        WITH missing AS MATERIALIZED (
          SELECT observations.id
          FROM observations
          WHERE NOT (observations.id = ANY($2::text[]))
            AND NOT EXISTS (
              SELECT 1 FROM observation_embeddings
              WHERE observation_embeddings.observation_id = observations.id
            )
          ORDER BY observations.id
          LIMIT $1
        )
        SELECT observations.id, observations.content, md5(observations.content) AS content_hash
        FROM missing
        INNER JOIN observations ON observations.id = missing.id
        ORDER BY observations.id
      `,
      [this.batchSize, skip],
    );
    return missing.rows;
  }

  /**
   * Notes whose vector came from older text or another model. Telling means
   * reading and hashing each note's text, so each call checks one slice of notes
   * after the cursor. Checking every note in one statement ran past the
   * statement time limit once there were 102,000 notes, and from then on no new
   * note got a vector.
   *
   * A slice with nothing to redo still counts as an idle call, so the next
   * slice waits the idle pause and a full pass over 102,000 notes takes about
   * 100 minutes. That is on purpose: hosted notes' text is never rewritten (the
   * one UPDATE writes the same text back), so in practice only a model change
   * makes vectors stale, and walking faster would keep a small box's CPU busy
   * all the time for no gain.
   */
  private async staleNotes(skip: string[]): Promise<PendingNote[]> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const slice = await this.client.query<{ last_id: string | null }>(
        `SELECT max(id) AS last_id FROM (SELECT id FROM observations WHERE id > $1 ORDER BY id LIMIT $2) AS slice`,
        [this.staleCursor, this.staleSliceSize],
      );
      const lastId = slice.rows[0]?.last_id ?? null;
      if (lastId === null) {
        if (this.staleCursor === '') return [];
        // Reached the end: start the next pass from the beginning.
        this.staleCursor = '';
        continue;
      }
      const stale = await this.client.query<PendingNote>(
        `
          SELECT observations.id, observations.content, md5(observations.content) AS content_hash
          FROM observations
          INNER JOIN observation_embeddings ON observation_embeddings.observation_id = observations.id
          WHERE observations.id > $2
            AND observations.id <= $3
            AND NOT (observations.id = ANY($4::text[]))
            AND (observation_embeddings.model <> $5
              OR observation_embeddings.content_hash <> md5(observations.content))
          ORDER BY observations.id
          LIMIT $1
        `,
        [this.batchSize, this.staleCursor, lastId, skip, EMBEDDING_MODEL_ID],
      );
      // A full batch may leave more of this slice to check: carry on from its last note.
      this.staleCursor = stale.rows.length === this.batchSize ? stale.rows[stale.rows.length - 1].id : lastId;
      return stale.rows;
    }
    return [];
  }
}
