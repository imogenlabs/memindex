import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Job } from 'bullmq';
import pg from 'pg';
import { ProviderObservationGenerator } from '../../../src/server/generation/ProviderObservationGenerator.js';
import { combineGenerationLedgers, type GenerationLedger, type HoldReason } from '../../../src/server/generation/ledger.js';
import { releaseHeldJobs } from '../../../src/server/generation/releaseHeldJobs.js';
import type { ServerGenerationProvider } from '../../../src/server/generation/providers/shared/types.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import { createIsolatedSchema, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;
const NOTE = '<observation><type>discovery</type><title>OK</title><facts><fact>f</fact></facts></observation>';

describe('combined ledgers and holds', () => {
  it('the first ledger with a reason holds, and every ledger records the hold', async () => {
    const held: string[] = [];
    const make = (name: string, reason: HoldReason | null): GenerationLedger => ({
      recordCost: async () => {}, countNotes: async () => {},
      holdReason: async () => reason,
      hold: async () => { held.push(name); },
      releasable: async (_p, limit) => [`${name}-1`, `${name}-2`, `${name}-3`].slice(0, limit),
    });
    const both = combineGenerationLedgers([make('a', null), make('b', 'cap'), make('c', 'allowance')])!;
    expect(await both.holdReason!(null as never, 't')).toBe('cap');
    await both.hold!(null as never, 'j', 'cap');
    expect(held).toEqual(['a', 'b', 'c']);
    expect(await both.releasable!(null as never, 4)).toEqual(['a-1', 'a-2', 'a-3', 'b-1']);
  });
});

describe('a job held for its team', () => {
  if (!testDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }

  ModeManager.getInstance().loadMode('code');

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let storage: PostgresStorageRepositories;
  let teamId: string;
  let projectId: string;
  let eventId: string;
  let jobId: string;

  class Provider implements ServerGenerationProvider {
    readonly providerLabel = 'openrouter' as const;
    calls = 0;
    async generate() { this.calls += 1; return { rawText: NOTE, providerLabel: this.providerLabel }; }
  }

  /** Holds while `reason` is set, in a table-free way: the hold is just a column the test adds. */
  function ledgerWith(state: { reason: HoldReason | null; throws?: boolean }): GenerationLedger & { holds: Array<[string, HoldReason]>; released: string[] } {
    const holds: Array<[string, HoldReason]> = [];
    const released: string[] = [];
    return {
      holds,
      released,
      recordCost: async () => {}, countNotes: async () => {},
      holdReason: async () => { if (state.throws) throw new Error('counter unreadable'); return state.reason; },
      hold: async (p, id, reason) => {
        holds.push([id, reason]);
        await p.query(`UPDATE observation_generation_jobs SET last_error = $2::jsonb WHERE id = $1`, [id, JSON.stringify({ hold: reason })]);
      },
      releasable: async () => [jobId],
      markReleased: async (_p, ids) => { released.push(...ids); },
    };
  }

  beforeEach(async () => {
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_gen_hold');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);
    const team = await storage.teams.create({ name: 'team' });
    const project = await storage.projects.create({ teamId: team.id, name: 'p' });
    teamId = team.id;
    projectId = project.id;
    const event = await storage.agentEvents.create({
      projectId, teamId, sourceAdapter: 'api', eventType: 'tool_use', payload: { x: 1 }, occurredAt: new Date(),
    });
    eventId = event.id;
    const job = await storage.observationGenerationJobs.create({
      projectId, teamId, sourceType: 'agent_event', sourceId: event.id, agentEventId: event.id,
      jobType: 'observation_generate_for_event',
    });
    jobId = job.id;
  });

  afterEach(async () => {
    if (client) {
      try { await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`); } catch {}
      client.release();
    }
    await pool.end();
  });

  const bullJob = () => ({
    id: 'bull-1',
    data: {
      kind: 'event', team_id: teamId, project_id: projectId, source_type: 'agent_event', source_id: eventId,
      generation_job_id: jobId, agent_event_id: eventId, api_key_id: null, actor_id: null, source_adapter: 'api',
    },
  } as unknown as Job<never>);

  const jobRow = async () => (await storage.observationGenerationJobs.getByIdForScope({ id: jobId, projectId, teamId }))!;
  const generatorFor = (provider: ServerGenerationProvider, ledger?: GenerationLedger) =>
    new ProviderObservationGenerator({ pool: pool as never, provider, ...(ledger ? { ledger } : {}) });

  it('is not sent to the provider, stays queued with its attempts untouched, and its queue job completes', async () => {
    const provider = new Provider();
    const ledger = ledgerWith({ reason: 'allowance' });
    const out = await generatorFor(provider, ledger).process(bullJob());
    expect(out).toEqual({ jobId, status: 'completed', observationCount: 0 });
    expect(provider.calls).toBe(0);
    const row = await jobRow();
    expect(row.status).toBe('queued');
    expect(row.attempts).toBe(0);
    expect(ledger.holds).toEqual([[jobId, 'allowance']]);
  });

  it('a counter that cannot be read holds the job instead of paying for it', async () => {
    const provider = new Provider();
    const ledger = ledgerWith({ reason: null, throws: true });
    await generatorFor(provider, ledger).process(bullJob());
    expect(provider.calls).toBe(0);
    expect(ledger.holds).toEqual([[jobId, 'unreadable']]);
    expect((await jobRow()).attempts).toBe(0);
  });

  it('runs as usual when the team may generate, and when there is no ledger or no allowance hook', async () => {
    const provider = new Provider();
    const out = await generatorFor(provider, ledgerWith({ reason: null })).process(bullJob());
    expect(out.observationCount).toBe(1);
    expect(provider.calls).toBe(1);
  });

  it('a ledger with no allowance hook means no limit', async () => {
    const provider = new Provider();
    const bare: GenerationLedger = { recordCost: async () => {}, countNotes: async () => {} };
    const out = await generatorFor(provider, bare).process(bullJob());
    expect(out.observationCount).toBe(1);
  });

  it('is not held again once it is running or finished: only queued jobs are gated', async () => {
    const provider = new Provider();
    await generatorFor(provider, ledgerWith({ reason: null })).process(bullJob());
    const ledger = ledgerWith({ reason: 'allowance' });
    const out = await generatorFor(provider, ledger).process(bullJob());
    expect(out.observationCount).toBe(0);
    expect(ledger.holds).toEqual([]);
    expect((await jobRow()).status).toBe('completed');
  });

  describe('release', () => {
    beforeEach(async () => {
      await client.query(`UPDATE observation_generation_jobs SET bullmq_job_id = 'evt_held_1' WHERE id = $1`, [jobId]);
    });

    const queueThat = (log: string[], fail = false) => ({
      add: async (id: string) => { if (fail) throw new Error('redis down'); log.push(`add ${id}`); },
      remove: async (id: string) => { log.push(`remove ${id}`); },
    });

    it('puts the job back in its queue under the same id', async () => {
      const log: string[] = [];
      const row = await jobRow();
      const ledger = ledgerWith({ reason: null });
      const released = await releaseHeldJobs({ pool: pool as never, ledger, resolveQueue: () => queueThat(log) });
      expect(released).toBe(1);
      expect(log).toEqual([`remove ${row.bullmqJobId}`, `add ${row.bullmqJobId}`]);
      expect(ledger.released).toEqual([jobId]);
    });

    it('keeps a job held, and never fails it, when the queue will not take it', async () => {
      const ledger = ledgerWith({ reason: null });
      const released = await releaseHeldJobs({ pool: pool as never, ledger, resolveQueue: () => queueThat([], true) });
      expect(released).toBe(0);
      expect(ledger.released).toEqual([]);
      expect((await jobRow()).status).toBe('queued');
    });

    it('leaves a job held when the queue still has a job under its id, rather than adding a duplicate it would ignore', async () => {
      const log: string[] = [];
      const ledger = ledgerWith({ reason: null });
      const queue = { ...queueThat(log), getJob: async () => ({ id: 'evt_held_1' }) };
      expect(await releaseHeldJobs({ pool: pool as never, ledger, resolveQueue: () => queue })).toBe(0);
      expect(log.filter(l => l.startsWith('add'))).toEqual([]);
      expect(ledger.released).toEqual([]);
    });

    it('two workers do not release at once: the one that does not get the lock skips its turn', async () => {
      const ledger = ledgerWith({ reason: null });
      const holder = await pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT pg_advisory_xact_lock(8204311)');
        expect(await releaseHeldJobs({ pool: pool as never, ledger, resolveQueue: () => queueThat([]) })).toBe(0);
        expect(ledger.released).toEqual([]);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
      expect(await releaseHeldJobs({ pool: pool as never, ledger, resolveQueue: () => queueThat([]) })).toBe(1);
    });

    it('does nothing for a ledger that holds nothing', async () => {
      const bare: GenerationLedger = { recordCost: async () => {}, countNotes: async () => {} };
      expect(await releaseHeldJobs({ pool: pool as never, ledger: bare, resolveQueue: () => queueThat([]) })).toBe(0);
      expect(await releaseHeldJobs({ pool: pool as never, ledger: undefined, resolveQueue: () => queueThat([]) })).toBe(0);
    });
  });
});
