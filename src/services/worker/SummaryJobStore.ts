import type { Database } from 'bun:sqlite';
import { chmodSync } from 'fs';
import { dirname } from 'path';
import type { PendingMessage } from '../worker-types.js';
import type { SummaryOutcome } from './SessionMessageBuffer.js';
import { logger } from '../../utils/logger.js';
import { ensurePrivateSpoolDirectory, sanitizeSpoolValue } from '../../shared/spool-privacy.js';

export interface SummaryJob {
  job_key: string;
  session_db_id: number;
  message: string;
  enqueued_at: number;
  state: 'pending' | 'sent' | 'parked' | 'done';
  client_attempt_id: string | null;
  result: string | null;
}

/** Local summary outbox. It shares the result writer's SQLite transaction. */
export class SummaryJobStore {
  constructor(readonly db: Database) {
    if (db.filename && db.filename !== ':memory:') {
      ensurePrivateSpoolDirectory(dirname(db.filename));
      // SQLite inherits the database mode when it creates new sidecars. Secure
      // existing ones too, before any summary content can reach the WAL.
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        try { chmodSync(`${db.filename}${suffix}`, 0o600); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    }
    db.run(`CREATE TABLE IF NOT EXISTS summary_jobs (
      job_key TEXT PRIMARY KEY,
      session_db_id INTEGER NOT NULL REFERENCES sdk_sessions(id) ON DELETE CASCADE,
      message TEXT NOT NULL,
      enqueued_at INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'sent', 'parked', 'done')),
      client_attempt_id TEXT,
      result TEXT
    )`);
  }

  enqueue(key: string, sessionDbId: number, message: PendingMessage, enqueuedAt: number): SummaryJob {
    this.db.query(`INSERT OR IGNORE INTO summary_jobs (job_key, session_db_id, message, enqueued_at)
      VALUES (?, ?, ?, ?)`).run(key, sessionDbId, JSON.stringify(sanitizeSpoolValue(message)), enqueuedAt);
    return this.get(key)!;
  }

  get(key: string): SummaryJob | null {
    return this.db.query('SELECT * FROM summary_jobs WHERE job_key = ?').get(key) as SummaryJob | null;
  }

  unfinished(): SummaryJob[] {
    return this.db.query("SELECT * FROM summary_jobs WHERE state != 'done' ORDER BY enqueued_at, rowid").all() as SummaryJob[];
  }

  sent(keys: string[], clientAttemptId: string): void {
    this.db.transaction(() => {
      for (const key of keys) this.db.query(`UPDATE summary_jobs SET state = 'sent', client_attempt_id = ?
        WHERE job_key = ? AND state != 'done'`).run(clientAttemptId, key);
    }).immediate();
  }

  park(key: string, clientAttemptId?: string): void {
    const result = this.db.query(`UPDATE summary_jobs SET state = 'parked', client_attempt_id = COALESCE(?, client_attempt_id)
      WHERE job_key = ? AND state != 'done'`).run(clientAttemptId ?? null, key);
    if (result.changes > 0) logger.warn('QUEUE', 'Summary job parked; automatic resend is disabled', {
      summaryJobKey: key, clientAttemptId,
    });
  }

  releaseUnspentSend(keys: string[], clientAttemptId: string): void {
    this.db.transaction(() => {
      for (const key of keys) this.db.query(`UPDATE summary_jobs SET state = 'pending', client_attempt_id = NULL
        WHERE job_key = ? AND state = 'sent' AND client_attempt_id = ?`).run(key, clientAttemptId);
    }).immediate();
  }

  unpark(key: string): void {
    this.db.query("UPDATE summary_jobs SET state = 'pending', client_attempt_id = NULL WHERE job_key = ? AND state = 'parked'").run(key);
  }

  complete(key: string, outcome: SummaryOutcome): void {
    this.db.transaction(() => {
      this.db.query("UPDATE summary_jobs SET state = 'done' WHERE job_key = ?").run(key);
      if (key.startsWith('summarize-') && outcome !== 'discarded') {
        this.db.query('INSERT OR IGNORE INTO hook_spool_consumed (entry_key, consumed_at_epoch_ms) VALUES (?, ?)')
          .run(`confirmed:${key}`, Date.now());
      }
    }).immediate();
  }

  storeResult<T extends { summaryId: number | null }>(keys: string[], write: () => T, skipped: boolean): T {
    return this.db.transaction(() => {
      const prior = keys.map(key => this.get(key)).find(job => job?.result);
      if (prior?.result) return JSON.parse(prior.result) as T;
      const result = write();
      for (const key of keys) {
        this.db.query('UPDATE summary_jobs SET result = ? WHERE job_key = ?').run(JSON.stringify(sanitizeSpoolValue(result)), key);
        this.complete(key, result.summaryId !== null ? 'stored' : skipped ? 'skipped' : 'discarded');
      }
      return result;
    }).immediate();
  }
}
