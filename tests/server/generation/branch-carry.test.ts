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

const RESPONSE = `
  <observation>
    <type>discovery</type>
    <title>Branch carried</title>
    <facts><fact>the branch rides along with the note</fact></facts>
  </observation>
`;

describe('generated notes carry the branch they were written on', () => {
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

  beforeEach(async () => {
    ModeManager.getInstance().loadMode('code');
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_branch_carry');
    pool = poolForSchema(testDatabaseUrl, schemaName);
    client = await pool.connect();
    await bootstrapServerPostgresSchema(client);
    storage = createPostgresStorageRepositories(client);
    const team = await storage.teams.create({ name: 'team-a' });
    const project = await storage.projects.create({ teamId: team.id, name: 'proj-a' });
    teamId = team.id;
    projectId = project.id;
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

  const poolArg = () => pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'];

  async function eventJob(input: { branch?: string; sessionMetadata?: Record<string, unknown> }) {
    const session = await storage.sessions.create({
      projectId,
      teamId,
      contentSessionId: `content-${crypto.randomUUID()}`,
      agentId: 'agent-1',
      platformSource: 'claude-code',
      metadata: input.sessionMetadata ?? {},
    });
    const event = await storage.agentEvents.create({
      projectId,
      teamId,
      serverSessionId: session.id,
      sourceAdapter: 'api',
      eventType: 'tool_use',
      payload: { tool: 'bash', input: 'ls' },
      metadata: input.branch ? { branch: input.branch } : {},
      occurredAt: new Date(),
    });
    const job = await storage.observationGenerationJobs.create({
      projectId,
      teamId,
      sourceType: 'agent_event',
      sourceId: event.id,
      agentEventId: event.id,
      serverSessionId: session.id,
      jobType: 'observation_generate_for_event',
    });
    await storage.observationGenerationJobs.transitionStatus({ id: job.id, projectId, teamId, status: 'processing' });
    return { session, event, job: (await storage.observationGenerationJobs.getByIdForScope({ id: job.id, projectId, teamId }))! };
  }

  it('copies the event branch onto the generated observation', async () => {
    const { job } = await eventJob({ branch: 'feat/x' });
    const outcome = await processGeneratedResponse({ pool: poolArg(), job, rawText: RESPONSE, providerLabel: 'fake', modelId: 'fake-1' });
    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;
    expect(outcome.observations).toHaveLength(1);
    expect(outcome.observations[0]!.metadata.branch).toBe('feat/x');
  });

  it('falls back to the session branch when the event has none', async () => {
    const { job } = await eventJob({ sessionMetadata: { branch: 'main' } });
    const outcome = await processGeneratedResponse({ pool: poolArg(), job, rawText: RESPONSE, providerLabel: 'fake', modelId: 'fake-1' });
    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;
    expect(outcome.observations[0]!.metadata.branch).toBe('main');
  });

  it('writes no branch when nothing knows one', async () => {
    const { job } = await eventJob({});
    const outcome = await processGeneratedResponse({ pool: poolArg(), job, rawText: RESPONSE, providerLabel: 'fake', modelId: 'fake-1' });
    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;
    expect('branch' in outcome.observations[0]!.metadata).toBe(false);
  });

  it('gives a session summary the branch of the latest event that had one', async () => {
    const { session } = await eventJob({ branch: 'feat/summary' });
    const summaryJob = await storage.observationGenerationJobs.create({
      projectId,
      teamId,
      sourceType: 'session_summary',
      sourceId: session.id,
      serverSessionId: session.id,
      jobType: 'observation_generate_session_summary',
    });
    await storage.observationGenerationJobs.transitionStatus({ id: summaryJob.id, projectId, teamId, status: 'processing' });
    const fresh = (await storage.observationGenerationJobs.getByIdForScope({ id: summaryJob.id, projectId, teamId }))!;
    const outcome = await processSessionSummaryResponse({
      pool: poolArg(),
      job: fresh,
      rawText: '<summary><request>ship it</request><completed>shipped</completed></summary>',
      providerLabel: 'fake',
      modelId: 'fake-1',
    });
    expect(outcome.kind).toBe('completed');
    if (outcome.kind !== 'completed') return;
    expect(outcome.observations[0]!.kind).toBe('summary');
    expect(outcome.observations[0]!.metadata.branch).toBe('feat/summary');
  });
});
