import type { PostgresPool, PostgresPoolClient } from '../../storage/postgres/pool.js';

/** What one provider call cost, as the provider reported it. Money is kept as integer micro-USD. */
export interface GenerationCostEntry {
  jobId: string;
  /** The job's attempt number when it was locked, so a retry is its own row. */
  attempt: number;
  teamId: string;
  sourceType: string;
  provider: string;
  model: string | null;
  generationId: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  costMicro: number | null;
}

/** Why a job was not given to the provider. Anything else read from a ledger counts as 'unreadable'. */
export type HoldReason = 'allowance' | 'cap' | 'unreadable';

/** What a team is told about its notes. Everything but the notice is for the extension's own routes. */
export interface GenerationStatus {
  /** One plain sentence for a person when notes are waiting or paused, else null. */
  notice: string | null;
  [detail: string]: unknown;
}

export interface NotesWritten {
  jobId: string;
  attempt: number;
  teamId: string;
  notes: number;
}

/**
 * Where an extension keeps count of what generation costs and how many notes a
 * team has been given. The open server knows nothing about plans: it only tells
 * the ledger what happened.
 */
export interface GenerationLedger {
  /** After a provider call returned, whatever came of the answer. A failure here never fails the job. */
  recordCost(pool: PostgresPool, entry: GenerationCostEntry): Promise<void>;
  /** Inside the transaction that writes the notes, so a rollback takes the count with it. */
  countNotes(client: PostgresPoolClient, written: NotesWritten): Promise<void>;
  /**
   * Asked before a job is locked or the provider is paid. A reason holds the job (it stays queued, its
   * attempts untouched); null lets it run. A ledger that cannot answer throws, and the job is held:
   * an unreadable counter must not become unlimited spending.
   */
  holdReason?(pool: PostgresPool, teamId: string): Promise<HoldReason | null>;
  /** Marks a queued job as held, so the release sweep can find it. */
  hold?(pool: PostgresPool, jobId: string, reason: HoldReason): Promise<void>;
  /**
   * Up to `limit` held jobs whose team may generate again, oldest first. Reading them changes nothing: a job
   * stays held until it has been put back in the queue and the ledger is told so (markReleased), so a worker
   * that stops half way leaves nothing stranded.
   */
  releasable?(pool: PostgresPool, limit: number): Promise<string[]>;
  /**
   * Clears the hold on jobs that were put back in the queue. `before` is the database's time from before the
   * first of them was published: a job held again since (it ran, and the team was out of notes after all)
   * keeps its new hold.
   */
  markReleased?(pool: PostgresPool, jobIds: string[], before: Date): Promise<void>;
  /** For the team's own usage page and session-start notice. Null for a team that is not counted. */
  status?(pool: PostgresPool, teamId: string): Promise<GenerationStatus | null>;
}

export function combineGenerationLedgers(ledgers: GenerationLedger[]): GenerationLedger | undefined {
  if (ledgers.length === 0) return undefined;
  if (ledgers.length === 1) return ledgers[0];
  return {
    recordCost: async (pool, entry) => { for (const l of ledgers) await l.recordCost(pool, entry); },
    countNotes: async (client, written) => { for (const l of ledgers) await l.countNotes(client, written); },
    holdReason: async (pool, teamId) => {
      for (const l of ledgers) {
        const reason = await l.holdReason?.(pool, teamId);
        if (reason) return reason;
      }
      return null;
    },
    hold: async (pool, jobId, reason) => { for (const l of ledgers) await l.hold?.(pool, jobId, reason); },
    releasable: async (pool, limit) => {
      const found: string[] = [];
      for (const l of ledgers) {
        if (found.length >= limit) break;
        found.push(...await l.releasable?.(pool, limit - found.length) ?? []);
      }
      return found;
    },
    markReleased: async (pool, jobIds, before) => { for (const l of ledgers) await l.markReleased?.(pool, jobIds, before); },
    status: async (pool, teamId) => {
      for (const l of ledgers) {
        const status = await l.status?.(pool, teamId);
        if (status) return status;
      }
      return null;
    },
  };
}
