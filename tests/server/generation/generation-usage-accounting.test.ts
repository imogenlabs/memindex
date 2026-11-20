import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import pg from 'pg';
import {
  bootstrapServerPostgresSchema,
  createPostgresStorageRepositories,
  type PostgresPoolClient,
  type PostgresStorageRepositories,
} from '../../../src/storage/postgres/index.js';
import {
  processGeneratedResponse,
  processSessionSummaryResponse,
} from '../../../src/server/generation/processGeneratedResponse.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { createIsolatedSchema, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('committed generation usage accounting', () => {
  if (!testDatabaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL for Postgres integration', () => {});
    return;
  }

  let pool: pg.Pool;
  let client: PostgresPoolClient;
  let schemaName: string;
  let storage: PostgresStorageRepositories;
  let teamId: string;
  let projectId: string;
  let eventId: string;
  let jobId: string;

  beforeEach(async () => {
    ModeManager.getInstance().loadMode('code');
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'mi_generation_usage');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);

    const team = await storage.teams.create({ name: 'team-a' });
    const project = await storage.projects.create({ teamId: team.id, name: 'proj-a' });
    teamId = team.id;
    projectId = project.id;

    const event = await storage.agentEvents.create({
      projectId,
      teamId,
      sourceAdapter: 'api',
      eventType: 'tool_use',
      payload: { tool: 'bash', input: 'ls' },
      occurredAt: new Date(),
    });
    eventId = event.id;

    const job = await storage.observationGenerationJobs.create({
      projectId,
      teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: event.id,
      jobType: 'observation_generate_for_event',
    });
    jobId = job.id;

  });

  afterEach(async () => {
    if (client) {
      try {
        await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
      } catch {}
      client.release();
    }
    await pool.end();
  });

  async function reloadJob() {
    return await storage.observationGenerationJobs.getByIdForScope({
      id: jobId,
      projectId,
      teamId,
    });
  }

  it('keeps committed notes when usage storage rejects the post-commit insert', async () => {
    const previous = process.env.MEMINDEX_USAGE_METERING;
    process.env.MEMINDEX_USAGE_METERING = '1';
    try {
      await client.query('ALTER TABLE usage_events ADD CONSTRAINT reject_usage CHECK (false)');
      await storage.observationGenerationJobs.transitionStatus({ id: jobId, projectId, teamId, status: 'processing' });
      const job = (await reloadJob())!;
      const outcome = await processGeneratedResponse({
        pool, job, providerLabel: 'fake', tokensUsed: 41,
        rawText: '<observation><type>discovery</type><title>The deployment succeeded</title></observation>',
      });
      expect(outcome.kind).toBe('completed');
      expect((await reloadJob())!.status).toBe('completed');
      expect(await storage.observations.listByProject({ projectId, teamId })).toHaveLength(1);
    } finally {
      if (previous === undefined) delete process.env.MEMINDEX_USAGE_METERING;
      else process.env.MEMINDEX_USAGE_METERING = previous;
    }
  });

  for (const summary of [false, true]) {
    for (const skipped of [false, true]) {
      it(`meters one committed ${summary ? 'summary' : 'event'} completion${skipped ? ' with no notes' : ''} across redelivery`, async () => {
        const previous = process.env.MEMINDEX_USAGE_METERING;
        process.env.MEMINDEX_USAGE_METERING = '1';
        try {
          let id = jobId;
          if (summary) {
            const session = await storage.sessions.create({ projectId, teamId, contentSessionId: crypto.randomUUID() });
            id = (await storage.observationGenerationJobs.create({ projectId, teamId,
              sourceType: 'session_summary', sourceId: session.id, serverSessionId: session.id,
              jobType: 'observation_generate_session_summary' })).id;
          }
          await storage.observationGenerationJobs.transitionStatus({ id, projectId, teamId, status: 'processing' });
          const job = (await storage.observationGenerationJobs.getByIdForScope({ id, projectId, teamId }))!;
          const rawText = skipped ? '<skip_summary reason="trivial" />' : summary
            ? '<summary><request>Recorded the deployment result</request></summary>'
            : '<observation><type>discovery</type><title>The deployment succeeded</title></observation>';
          const processor = summary ? processSessionSummaryResponse : processGeneratedResponse;
          const input = { pool, job, rawText, providerLabel: 'fake', tokensUsed: 41 };
          expect((await processor(input)).kind).toBe('completed');
          expect((await processor(input)).kind).toBe('completed');
          const result = await client.query('SELECT kind, sum(quantity)::int AS total FROM usage_events GROUP BY kind');
          const totals = Object.fromEntries(result.rows.map(row => [row.kind, row.total]));
          expect(totals.tokens).toBe(41);
          expect(totals.observation ?? 0).toBe(skipped ? 0 : 1);
        } finally {
          if (previous === undefined) delete process.env.MEMINDEX_USAGE_METERING;
          else process.env.MEMINDEX_USAGE_METERING = previous;
        }
      });
    }
  }
});
