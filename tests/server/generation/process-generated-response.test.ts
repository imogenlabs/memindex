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
  markGenerationFailed,
} from '../../../src/server/generation/processGeneratedResponse.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { createIsolatedSchema, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('processGeneratedResponse + markGenerationFailed', () => {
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
    schemaName = await createIsolatedSchema(testDatabaseUrl, 'cm_phase5');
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

  for (const rejectedAction of ['observation.created', 'generation_job.completed', 'both']) {
    it(`commits notes and completion when ${rejectedAction} audit inserts fail in Postgres`, async () => {
      // A real SQL error poisons the transaction until rolled back to a savepoint.
      const check = rejectedAction === 'both' ? 'false' : `action <> '${rejectedAction}'`;
      await client.query(`ALTER TABLE audit_log ADD CONSTRAINT reject_generated_audit CHECK (${check})`);
      await storage.observationGenerationJobs.transitionStatus({ id: jobId, projectId, teamId, status: 'processing' });
      const outcome = await processGeneratedResponse({
        pool,
        job: (await reloadJob())!,
        rawText: `
          <observation><type>discovery</type><title>First retained note</title></observation>
          <observation><type>discovery</type><title>Second retained note</title></observation>
        `,
        providerLabel: 'fake',
      });
      expect(outcome.kind).toBe('completed');
      expect((await reloadJob())!.status).toBe('completed');
      const notes = await storage.observations.listByProject({ projectId, teamId });
      expect(notes).toHaveLength(2);
      const sources = await client.query('SELECT * FROM observation_sources WHERE generation_job_id = $1', [jobId]);
      expect(sources.rows).toHaveLength(2);
      const events = await client.query("SELECT * FROM observation_generation_job_events WHERE generation_job_id = $1 AND event_type = 'completed'", [jobId]);
      expect(events.rows).toHaveLength(1);
      expect(events.rows[0].details.observationCount).toBe(2);
      const audit = await client.query('SELECT action FROM audit_log ORDER BY created_at');
      expect(audit.rows.map(row => row.action)).toEqual(rejectedAction === 'both' ? []
        : rejectedAction === 'observation.created' ? ['generation_job.completed']
        : ['observation.created', 'observation.created']);
    });
  }

  it('stores the full generation work tokens on every note, like the local worker', async () => {
    await storage.observationGenerationJobs.transitionStatus({ id: jobId, projectId, teamId, status: 'processing' });
    const outcome = await processGeneratedResponse({
      pool,
      job: (await reloadJob())!,
      rawText: `
        <observation><type>discovery</type><title>First finding</title><narrative>First fact.</narrative></observation>
        <observation><type>discovery</type><title>Second finding</title><narrative>Second fact.</narrative></observation>
      `,
      providerLabel: 'fake',
      // 1,000 input + 234 output: the local worker stores 1,234 on each note.
      tokensUsed: 1234,
    });

    expect(outcome.kind).toBe('completed');
    const notes = await storage.observations.listByProject({ projectId, teamId });
    expect(notes).toHaveLength(2);
    for (const note of notes) {
      expect(note.metadata.discoveryTokens).toBe(1234);
    }
  });

  for (const tokensUsed of [undefined, 0]) {
    it(`omits discoveryTokens when provider usage is ${tokensUsed}`, async () => {
      await storage.observationGenerationJobs.transitionStatus({ id: jobId, projectId, teamId, status: 'processing' });
      await processGeneratedResponse({
        pool,
        job: (await reloadJob())!,
        rawText: '<observation><type>discovery</type><title>Unmeasured finding</title></observation>',
        providerLabel: 'fake',
        ...(tokensUsed !== undefined ? { tokensUsed } : {}),
      });

      const notes = await storage.observations.listByProject({ projectId, teamId });
      expect(notes).toHaveLength(1);
      expect(notes[0]!.metadata).not.toHaveProperty('discoveryTokens');
    });
  }

  it('persists a summary job answered with <observation> blocks instead of dropping it', async () => {
    const session = await storage.sessions.create({
      projectId,
      teamId,
      contentSessionId: `content-${crypto.randomUUID()}`,
      agentId: 'agent-1',
      platformSource: 'claude-code',
      metadata: {},
    });

    const summaryJob = await storage.observationGenerationJobs.create({
      projectId,
      teamId,
      sourceType: 'session_summary',
      sourceId: session.id,
      serverSessionId: session.id,
      jobType: 'observation_generate_session_summary',
    });

    await storage.observationGenerationJobs.transitionStatus({
      id: summaryJob.id,
      projectId,
      teamId,
      status: 'processing',
    });

    const fresh = (await storage.observationGenerationJobs.getByIdForScope({
      id: summaryJob.id,
      projectId,
      teamId,
    }))!;

    const outcome = await processSessionSummaryResponse({
      pool: pool as unknown as Parameters<typeof processSessionSummaryResponse>[0]['pool'],
      job: fresh,
      rawText: `
        <observation>
          <type>discovery</type>
          <title>Session arc</title>
          <facts><fact>the run ended with the queue drained</fact></facts>
        </observation>
      `,
      providerLabel: 'fake',
      modelId: 'fake-1',
    });

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      expect(outcome.observations.length).toBeGreaterThan(0);
      expect(outcome.observations[0]!.content).toContain('queue drained');
    }

    const reloaded = await storage.observationGenerationJobs.getByIdForScope({
      id: summaryJob.id,
      projectId,
      teamId,
    });
    expect(reloaded?.status).toBe('completed');
  });

  it('persists a concepts-only response instead of completing the job empty', async () => {
    const session = await storage.sessions.create({
      projectId,
      teamId,
      contentSessionId: `content-${crypto.randomUUID()}`,
      agentId: 'agent-1',
      platformSource: 'claude-code',
      metadata: {},
    });

    const summaryJob = await storage.observationGenerationJobs.create({
      projectId,
      teamId,
      sourceType: 'session_summary',
      sourceId: session.id,
      serverSessionId: session.id,
      jobType: 'observation_generate_session_summary',
    });

    await storage.observationGenerationJobs.transitionStatus({
      id: summaryJob.id,
      projectId,
      teamId,
      status: 'processing',
    });

    const fresh = (await storage.observationGenerationJobs.getByIdForScope({
      id: summaryJob.id,
      projectId,
      teamId,
    }))!;

    const outcome = await processSessionSummaryResponse({
      pool: pool as unknown as Parameters<typeof processSessionSummaryResponse>[0]['pool'],
      job: fresh,
      rawText: `
        <observation>
          <type>discovery</type>
          <concepts><concept>outbox drain</concept><concept>valkey backpressure</concept></concepts>
        </observation>
      `,
      providerLabel: 'fake',
      modelId: 'fake-1',
    });

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      expect(outcome.observations).toHaveLength(1);
      expect(outcome.observations[0]!.content).toContain('outbox drain');
      expect(outcome.observations[0]!.content).toContain('valkey backpressure');
      expect(outcome.privateContentDetected).toBe(false);
    }
  });

  it('persists a concepts-only observation on the per-event path', async () => {
    await storage.observationGenerationJobs.transitionStatus({
      id: jobId,
      projectId,
      teamId,
      status: 'processing',
    });
    const fresh = (await reloadJob())!;

    const outcome = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: `
        <observation>
          <type>discovery</type>
          <concepts><concept>lease renewal</concept></concepts>
        </observation>
      `,
      providerLabel: 'fake',
      modelId: 'fake-1',
    });

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      expect(outcome.observations).toHaveLength(1);
      expect(outcome.observations[0]!.content).toContain('lease renewal');
    }
  });

  it('persists observation, links source, and marks job completed for valid XML', async () => {
    const xml = `
      <observation>
        <type>discovery</type>
        <title>Tool ran</title>
        <facts><fact>command was ls</fact></facts>
      </observation>
    `;
    const job = await reloadJob();
    expect(job).toBeTruthy();

    await storage.observationGenerationJobs.transitionStatus({
      id: jobId,
      projectId,
      teamId,
      status: 'processing',
    });

    const fresh = (await reloadJob())!;
    const outcome = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: xml,
      providerLabel: 'fake',
      modelId: 'fake-1',
    });

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      expect(outcome.observations).toHaveLength(1);
      expect(outcome.observations[0]!.generationKey).toMatch(/^generation:v1:/);
    }

    const reloaded = await reloadJob();
    expect(reloaded?.status).toBe('completed');

    const sources = await storage.observationSources.listByObservationForScope({
      observationId: outcome.kind === 'completed' ? outcome.observations[0]!.id : '',
      projectId,
      teamId,
    });
  expect(sources).toHaveLength(1);
  expect(sources[0]!.sourceType).toBe('agent_event');
  expect(sources[0]!.sourceId).toBe(eventId);
  expect(sources[0]!.generationJobId).toBe(jobId);
  });

  it('persists freeform prose from a closed observation block', async () => {
    const xml = `
      <observation>
        This deploy unblocked the worker restart path after the queue drained.
      </observation>
    `;

    await storage.observationGenerationJobs.transitionStatus({
      id: jobId,
      projectId,
      teamId,
      status: 'processing',
    });

    const fresh = (await reloadJob())!;
    const outcome = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: xml,
      providerLabel: 'fake',
      modelId: 'fake-1',
    });

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      expect(outcome.observations).toHaveLength(1);
      expect(outcome.observations[0]!.content).toContain('This deploy unblocked the worker restart path');
      expect(outcome.observations[0]!.metadata.title).toBe('This deploy unblocked the worker restart path after the queue drained.');
      expect(outcome.observations[0]!.content).not.toContain('This deploy unblocked the worker restart path after the queue drained.\n\nThis deploy unblocked the worker restart path after the queue drained.');
    }
  });

  it('records token + observation usage when metering is enabled', async () => {
    const prev = process.env.MEMINDEX_USAGE_METERING;
    process.env.MEMINDEX_USAGE_METERING = '1';
    try {
      const xml = `
        <observation>
          <type>discovery</type>
          <title>Metered</title>
          <facts><fact>token metering</fact></facts>
        </observation>
      `;
      await storage.observationGenerationJobs.transitionStatus({ id: jobId, projectId, teamId, status: 'processing' });
      const fresh = (await reloadJob())!;
      const outcome = await processGeneratedResponse({
        pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
        job: fresh,
        rawText: xml,
        providerLabel: 'fake',
        modelId: 'fake-1',
        tokensUsed: 1234,
      });
      expect(outcome.kind).toBe('completed');

      const usage = await pool.query(
        `SELECT kind, SUM(quantity)::bigint AS total FROM usage_events WHERE team_id = $1 GROUP BY kind`,
        [teamId],
      );
      const byKind: Record<string, number> = {};
      for (const r of usage.rows) byKind[r.kind] = Number(r.total);
      expect(byKind.tokens).toBe(1234);
      expect(byKind.observation).toBe(1);
    } finally {
      if (prev === undefined) delete process.env.MEMINDEX_USAGE_METERING;
      else process.env.MEMINDEX_USAGE_METERING = prev;
    }
  });

  it('does NOT record usage when metering is disabled', async () => {
    const prev = process.env.MEMINDEX_USAGE_METERING;
    delete process.env.MEMINDEX_USAGE_METERING;
    try {
      const xml = `<observation><type>discovery</type><title>x</title><facts><fact>f</fact></facts></observation>`;
      await storage.observationGenerationJobs.transitionStatus({ id: jobId, projectId, teamId, status: 'processing' });
      const fresh = (await reloadJob())!;
      await processGeneratedResponse({
        pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
        job: fresh, rawText: xml, providerLabel: 'fake', modelId: 'fake-1', tokensUsed: 999,
      });
      const n = await pool.query(`SELECT count(*)::int AS n FROM usage_events WHERE team_id = $1`, [teamId]);
      expect(n.rows[0]?.n).toBe(0);
    } finally {
      if (prev !== undefined) process.env.MEMINDEX_USAGE_METERING = prev;
    }
  });

  it('replaying the same job yields exactly one observation (idempotency)', async () => {
    const xml = `<observation><type>discovery</type><title>Same</title><facts><fact>same</fact></facts></observation>`;

    await storage.observationGenerationJobs.transitionStatus({
      id: jobId,
      projectId,
      teamId,
      status: 'processing',
    });

    const fresh = (await reloadJob())!;
    const first = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: xml,
      providerLabel: 'fake',
    });
    expect(first.kind).toBe('completed');

    const second = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: xml,
      providerLabel: 'fake',
    });
    expect(second.kind).toBe('completed');

    const list = await storage.observations.listByProject({ projectId, teamId });
    expect(list).toHaveLength(1);
  });

  it('marks job completed with no observation when the response is a skip_summary', async () => {
    await storage.observationGenerationJobs.transitionStatus({
      id: jobId,
      projectId,
      teamId,
      status: 'processing',
    });
    const fresh = (await reloadJob())!;
    const outcome = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: '<skip_summary reason="all_events_private" />',
      providerLabel: 'fake',
    });
    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      expect(outcome.observations).toHaveLength(0);
      expect(outcome.privateContentDetected).toBe(true);
    }

    const list = await storage.observations.listByProject({ projectId, teamId });
    expect(list).toHaveLength(0);

    const reloaded = await reloadJob();
    expect(reloaded?.status).toBe('completed');
  });

  it('returns parse_error and does not write observations for malformed XML', async () => {
    await storage.observationGenerationJobs.transitionStatus({
      id: jobId,
      projectId,
      teamId,
      status: 'processing',
    });
    const fresh = (await reloadJob())!;
    const outcome = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: 'this is just prose without any xml',
      providerLabel: 'fake',
    });
    expect(outcome.kind).toBe('parse_error');

    const list = await storage.observations.listByProject({ projectId, teamId });
    expect(list).toHaveLength(0);

    const reloaded = await reloadJob();
    expect(reloaded?.status).toBe('processing');
  });

  it('copies the session folder label onto generated observation metadata', async () => {
    const session = await storage.sessions.create({
      projectId,
      teamId,
      externalSessionId: 'ext-session-folder',
      metadata: { project: 'my-folder' },
    });
    const event = await storage.agentEvents.create({
      projectId,
      teamId,
      sourceAdapter: 'api',
      eventType: 'tool_use',
      payload: { tool: 'bash', input: 'pwd' },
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
    await storage.observationGenerationJobs.transitionStatus({
      id: job.id,
      projectId,
      teamId,
      status: 'processing',
    });
    const fresh = (await storage.observationGenerationJobs.getByIdForScope({
      id: job.id,
      projectId,
      teamId,
    }))!;

    const outcome = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: `
        <observation>
          <type>discovery</type>
          <title>Folder travels</title>
          <facts><fact>session metadata carries the folder</fact></facts>
        </observation>
      `,
      providerLabel: 'fake',
    });

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      expect(outcome.observations).toHaveLength(1);
      expect(outcome.observations[0]!.metadata.project).toBe('my-folder');
    }
  });

  it('writes project: null when the job carries no server session (legacy jobs)', async () => {
    await storage.observationGenerationJobs.transitionStatus({
      id: jobId,
      projectId,
      teamId,
      status: 'processing',
    });
    const fresh = (await reloadJob())!;
    const outcome = await processGeneratedResponse({
      pool: pool as unknown as Parameters<typeof processGeneratedResponse>[0]['pool'],
      job: fresh,
      rawText: `
        <observation>
          <type>discovery</type>
          <title>No session</title>
          <facts><fact>legacy job without a session row</fact></facts>
        </observation>
      `,
      providerLabel: 'fake',
    });

    expect(outcome.kind).toBe('completed');
    if (outcome.kind === 'completed') {
      expect(outcome.observations[0]!.metadata.project).toBeNull();
    }
  });

  it('markGenerationFailed routes to retry when retryable and attempts left', async () => {
    await storage.observationGenerationJobs.transitionStatus({
      id: jobId,
      projectId,
      teamId,
      status: 'processing',
    });
    const fresh = (await reloadJob())!;
    await markGenerationFailed({
      pool: pool as unknown as Parameters<typeof markGenerationFailed>[0]['pool'],
      job: fresh,
      reason: 'transient',
      classification: 'transient',
      retryable: true,
    });
    const reloaded = await reloadJob();
    expect(reloaded?.status).toBe('queued');
  });
});
