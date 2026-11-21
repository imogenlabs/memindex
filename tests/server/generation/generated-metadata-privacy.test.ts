import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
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
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';
import { buildObservationGenerationKey } from '../../../src/storage/postgres/observations.js';
import { createIsolatedSchema, poolForSchema, quoteIdentifier } from '../../sdk/pg-isolation.js';

const testDatabaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;

describe('generated metadata privacy', () => {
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

  for (const summary of [false, true]) {
    it(`removes private text from generated ${summary ? 'summary' : 'observation'} metadata`, async () => {
      let id = jobId;
      if (summary) {
        const session = await storage.sessions.create({ projectId, teamId, contentSessionId: crypto.randomUUID() });
        id = (await storage.observationGenerationJobs.create({ projectId, teamId,
          sourceType: 'session_summary', sourceId: session.id, serverSessionId: session.id,
          jobType: 'observation_generate_session_summary' })).id;
      }
      await storage.observationGenerationJobs.transitionStatus({ id, projectId, teamId, status: 'processing' });
      const job = (await storage.observationGenerationJobs.getByIdForScope({ id, projectId, teamId }))!;
      const rawText = summary
        ? '<summary><request>Public request <private>hidden-request</private></request><learned>Public learning <memindex-context>hidden-learning</memindex-context></learned></summary>'
        : '<observation><type>discovery</type><title>Public title <private>hidden-title</private></title><facts><fact>Public fact <memindex-context>hidden-fact</memindex-context></fact></facts><files_read><file>src/public.ts</file><file><private>hidden-file</private></file></files_read></observation>';
      const processor = summary ? processSessionSummaryResponse : processGeneratedResponse;
      const outcome = await processor({ pool, job, providerLabel: 'fake', rawText });
      expect(outcome.kind).toBe('completed');
      const [stored] = await storage.observations.listByProject({ projectId, teamId });
      expect(stored).toBeDefined();
      expect(stored!.content).not.toContain('hidden-');
      expect(JSON.stringify(stored!.metadata)).not.toContain('hidden-');
      if (summary) {
        expect(stored!.metadata.request).toBe('Public request');
        expect(stored!.metadata.learned).toBe('Public learning');
      } else {
        expect(stored!.metadata.title).toBe('Public title');
        expect(stored!.metadata.facts).toEqual(['Public fact']);
        expect(stored!.metadata.files_read).toContain('src/public.ts');
      }
    });

    it(`redacts generated ${summary ? 'summary' : 'observation'} content and metadata once`, async () => {
      const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockReturnValue({
        ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_REDACT_ENABLED: 'true',
        MEMINDEX_REDACT_CUSTOM_PATTERNS: JSON.stringify([{ name: 'token', regex: 'token' }]),
      });
      _resetRedactionConfigCache();
      try {
        let id = jobId;
        if (summary) {
          const session = await storage.sessions.create({ projectId, teamId });
          id = (await storage.observationGenerationJobs.create({ projectId, teamId,
            sourceType: 'session_summary', sourceId: session.id, serverSessionId: session.id,
            jobType: 'observation_generate_session_summary' })).id;
        }
        await storage.observationGenerationJobs.transitionStatus({ id, projectId, teamId, status: 'processing' });
        const job = (await storage.observationGenerationJobs.getByIdForScope({ id, projectId, teamId }))!;
        const rawText = summary
          ? '<summary><request>Public token <private>hidden</private></request></summary>'
          : '<observation><type>discovery</type><title>Public token <private>hidden</private></title></observation>';
        const outcome = await (summary ? processSessionSummaryResponse : processGeneratedResponse)({ pool, job, providerLabel: 'fake', rawText });
        expect(outcome.kind).toBe('completed');
        const [stored] = await storage.observations.listByProject({ projectId, teamId });
        const expected = "Public <redacted type='token'/>";
        expect(stored!.content).toBe(summary ? `Request: ${expected}` : expected);
        expect(stored!.metadata[summary ? 'request' : 'title']).toBe(expected);
        expect(stored!.generationKey).toBe(buildObservationGenerationKey({
          generationJobId: id, parsedObservationIndex: 0, content: stored!.content,
        }));
      } finally {
        settings.mockRestore();
        _resetRedactionConfigCache();
      }
    });
  }

  it('still completes without saving a generated note containing only private text', async () => {
    await storage.observationGenerationJobs.transitionStatus({ id: jobId, projectId, teamId, status: 'processing' });
    const job = (await reloadJob())!;
    const outcome = await processGeneratedResponse({ pool, job, providerLabel: 'fake',
      rawText: '<observation><type>discovery</type><title><private>hidden</private></title></observation>' });
    expect(outcome.kind).toBe('completed');
    expect(await storage.observations.listByProject({ projectId, teamId })).toEqual([]);
    expect((await reloadJob())!.status).toBe('completed');
  });
});
