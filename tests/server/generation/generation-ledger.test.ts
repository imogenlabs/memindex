import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Job } from 'bullmq';
import pg from 'pg';
import { ProviderObservationGenerator } from '../../../src/server/generation/ProviderObservationGenerator.js';
import { OpenRouterObservationProvider } from '../../../src/server/generation/providers/OpenRouterObservationProvider.js';
import type { GenerationCostEntry, GenerationLedger, NotesWritten } from '../../../src/server/generation/ledger.js';
import { combineGenerationLedgers } from '../../../src/server/generation/ledger.js';
import type { ServerGenerationContext, ServerGenerationProvider, ServerGenerationResult } from '../../../src/server/generation/providers/shared/types.js';
import { createServerService } from '../../../src/server/runtime/create-server-service.js';
import { DisabledServerGenerationWorkerManager, DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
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

const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const context = (): ServerGenerationContext => ({
  job: {
    id: 'job-1', projectId: 'p', teamId: 't', agentEventId: 'evt-1', sourceType: 'agent_event', sourceId: 'evt-1',
    serverSessionId: null, jobType: 'observation_generate_for_event', status: 'processing', idempotencyKey: 'k',
    bullmqJobId: null, attempts: 1, maxAttempts: 3, nextAttemptAtEpoch: null, lockedAtEpoch: null, lockedBy: null,
    completedAtEpoch: null, failedAtEpoch: null, cancelledAtEpoch: null, lastError: null, payload: {},
    createdAtEpoch: 0, updatedAtEpoch: 0,
  },
  events: [{
    id: 'evt-1', projectId: 'p', teamId: 't', serverSessionId: null, sourceAdapter: 'api', sourceEventId: null,
    idempotencyKey: 'ik', eventType: 'tool_use', platformSource: 'claude', payload: { x: 1 }, metadata: {},
    occurredAtEpoch: 1_700_000_000_000, receivedAtEpoch: 1_700_000_000_000, createdAtEpoch: 1_700_000_000_000,
  }],
  project: { projectId: 'p', teamId: 't', serverSessionId: null, projectName: 'proj' },
});

describe('OpenRouter provider: what the call cost', () => {
  it('asks OpenRouter to report the cost, since it reports tokens only otherwise', async () => {
    let body: Record<string, unknown> = {};
    const provider = new OpenRouterObservationProvider({
      apiKey: 'k',
      fetchImpl: (async (_url: string, init: { body: string }) => {
        body = JSON.parse(init.body);
        return jsonResponse({ choices: [{ message: { content: NOTE } }] });
      }) as unknown as typeof fetch,
    });
    await provider.generate(context());
    expect(body.usage).toEqual({ include: true });
  });

  it('hands back the id, the tokens and the cost exactly as OpenRouter reported them', async () => {
    const provider = new OpenRouterObservationProvider({
      apiKey: 'k',
      fetchImpl: (async () => jsonResponse({
        id: 'gen-1730000000-abc',
        choices: [{ message: { content: NOTE } }],
        usage: {
          prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020, cost: 0.000421,
          prompt_tokens_details: { cached_tokens: 10 }, completion_tokens_details: { reasoning_tokens: 30 },
        },
      })) as unknown as typeof fetch,
    });
    const result = await provider.generate(context());
    expect(result.usage).toEqual({
      generationId: 'gen-1730000000-abc', costUsd: 0.000421, promptTokens: 900, completionTokens: 120, cachedTokens: 10, reasoningTokens: 30,
    });
    expect(result.tokensUsed).toBe(1020);
  });

  it('reports no usage when the answer carries none, and ignores numbers that cannot be right', async () => {
    const bare = new OpenRouterObservationProvider({
      apiKey: 'k', fetchImpl: (async () => jsonResponse({ choices: [{ message: { content: NOTE } }] })) as unknown as typeof fetch,
    });
    expect((await bare.generate(context())).usage).toBeUndefined();
    const odd = new OpenRouterObservationProvider({
      apiKey: 'k',
      fetchImpl: (async () => jsonResponse({
        choices: [{ message: { content: NOTE } }], usage: { cost: -1, prompt_tokens: '12', completion_tokens: null },
      })) as unknown as typeof fetch,
    });
    expect((await odd.generate(context())).usage).toBeUndefined();
  });
});

describe('combineGenerationLedgers', () => {
  it('is nothing for no ledgers, the ledger itself for one, and every ledger in turn for several', async () => {
    expect(combineGenerationLedgers([])).toBeUndefined();
    const calls: string[] = [];
    const make = (name: string): GenerationLedger => ({
      recordCost: async () => { calls.push(`${name}.cost`); },
      countNotes: async () => { calls.push(`${name}.notes`); },
    });
    const one = make('a');
    expect(combineGenerationLedgers([one])).toBe(one);
    const both = combineGenerationLedgers([make('a'), make('b')])!;
    await both.recordCost(null as never, {} as GenerationCostEntry);
    await both.countNotes(null as never, {} as NotesWritten);
    expect(calls).toEqual(['a.cost', 'b.cost', 'a.notes', 'b.notes']);
  });
});

describe('createServerService and the ledger', () => {
  it('asks each extension for its ledger before it builds the worker, with the pool', async () => {
    const asked: unknown[] = [];
    const pool = { query: async () => ({ rows: [] }), end: async () => {} } as never;
    await createServerService({
      pool,
      bootstrapSchema: false,
      skipEnvValidation: true,
      queueManager: new DisabledServerQueueManager('test'),
      generationWorkerManager: new DisabledServerGenerationWorkerManager('test'),
      extensions: [{
        name: 'counts',
        generationLedger: (ctx) => {
          asked.push(ctx.pool);
          return { recordCost: async () => {}, countNotes: async () => {} };
        },
      }],
    });
    expect(asked).toEqual([pool]);
  });
});

describe('the generator and its ledger', () => {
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
    constructor(private readonly answer: string, private readonly usage?: ServerGenerationResult['usage']) {}
    async generate(): Promise<ServerGenerationResult> {
      return { rawText: this.answer, providerLabel: this.providerLabel, modelId: 'm', ...(this.usage ? { usage: this.usage } : {}) };
    }
  }

  class RecordingLedger implements GenerationLedger {
    costs: GenerationCostEntry[] = [];
    counted: NotesWritten[] = [];
    countedInside: unknown[] = [];
    failCost = false;
    async recordCost(_pool: unknown, entry: GenerationCostEntry) {
      if (this.failCost) throw new Error('ledger down');
      this.costs.push(entry);
    }
    async countNotes(c: PostgresPoolClient, written: NotesWritten) {
      this.counted.push(written);
      this.countedInside.push(c);
    }
  }

  beforeEach(async () => {
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_gen_ledger');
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

  const generatorFor = (provider: ServerGenerationProvider, ledger?: GenerationLedger) =>
    new ProviderObservationGenerator({ pool: pool as never, provider, ...(ledger ? { ledger } : {}) });

  it('records the cost in micro-dollars with the job, the attempt and the team, then counts the notes it wrote', async () => {
    const ledger = new RecordingLedger();
    await generatorFor(new Provider(NOTE + NOTE, { generationId: 'gen-1', costUsd: 0.0004215, promptTokens: 5 }), ledger).process(bullJob());
    expect(ledger.costs).toEqual([{
      jobId, attempt: 1, teamId, sourceType: 'agent_event', provider: 'openrouter', model: 'm', generationId: 'gen-1',
      promptTokens: 5, completionTokens: null, cachedTokens: null, reasoningTokens: null, costMicro: 422,
    }]);
    expect(ledger.counted).toEqual([{ jobId, attempt: 1, teamId, notes: 2 }]);
  });

  it('counts inside the transaction that writes the notes, with the same connection', async () => {
    const ledger = new RecordingLedger();
    ledger.countNotes = async (c) => {
      const { rows } = await c.query(`SELECT count(*)::int AS n FROM observations WHERE team_id = $1`, [teamId]);
      // The notes are visible to the counter only because it shares their transaction.
      expect(rows[0]!.n).toBe(1);
      const outside = await pool.query(`SELECT count(*)::int AS n FROM observations WHERE team_id = $1`, [teamId]);
      expect(outside.rows[0]!.n).toBe(0);
    };
    const out = await generatorFor(new Provider(NOTE), ledger).process(bullJob());
    expect(out.observationCount).toBe(1);
  });

  it('a count that fails is taken back on its own: the notes and the job are kept', async () => {
    const ledger = new RecordingLedger();
    ledger.countNotes = async (c) => {
      await c.query('SELECT * FROM a_table_that_is_not_there');
    };
    const out = await generatorFor(new Provider(NOTE), ledger).process(bullJob());
    expect(out.observationCount).toBe(1);
    const { rows } = await client.query(`SELECT 1 FROM observations WHERE team_id = $1`, [teamId]);
    expect(rows).toHaveLength(1);
    const job = await storage.observationGenerationJobs.getByIdForScope({ id: jobId, projectId, teamId });
    expect(job?.status).toBe('completed');
  });

  it('records the cost of an answer it could not use, and counts nothing for it', async () => {
    const ledger = new RecordingLedger();
    await expect(generatorFor(new Provider('not xml <<', { costUsd: 0.001 }), ledger).process(bullJob())).rejects.toThrow();
    expect(ledger.costs).toHaveLength(1);
    expect(ledger.costs[0]!.costMicro).toBe(1000);
    expect(ledger.counted).toHaveLength(0);
  });

  it('keeps the cost empty, not zero, when the provider did not say', async () => {
    const ledger = new RecordingLedger();
    await generatorFor(new Provider(NOTE), ledger).process(bullJob());
    expect(ledger.costs[0]!.costMicro).toBeNull();
  });

  it('a ledger that cannot be written costs a log line, never the note', async () => {
    const ledger = new RecordingLedger();
    ledger.failCost = true;
    const out = await generatorFor(new Provider(NOTE, { costUsd: 0.1 }), ledger).process(bullJob());
    expect(out.observationCount).toBe(1);
  });

  it('without a ledger nothing changes', async () => {
    const out = await generatorFor(new Provider(NOTE, { costUsd: 0.1 })).process(bullJob());
    expect(out.observationCount).toBe(1);
  });
});
