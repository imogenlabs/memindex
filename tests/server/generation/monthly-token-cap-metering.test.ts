import { describe, expect, it } from 'bun:test';
import type pg from 'pg';
import { processGeneratedResponse } from '../../../src/server/generation/processGeneratedResponse.js';
import type { PostgresObservationGenerationJob as ObservationGenerationJob } from '../../../src/storage/postgres/generation-jobs.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';

function createFakePool(jobRow: Record<string, unknown>) {
  const usageInserts: Array<{ kind: string; quantity: number }> = [];
  const nowIso = new Date().toISOString();

  const query = async (sql: string, params?: unknown[]) => {
    const trimmed = sql.trim();
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i.test(trimmed)) {
      return { rows: [], rowCount: 0 };
    }
    if (/FROM\s+projects/i.test(trimmed)) {
      return { rows: [{ id: jobRow.project_id }], rowCount: 1 };
    }
    if (/SELECT[\s\S]*FROM\s+observation_generation_jobs/i.test(trimmed)) {
      return { rows: [jobRow], rowCount: 1 };
    }
    if (/SELECT[\s\S]*FROM\s+agent_events/i.test(trimmed)) {
      return { rows: [{ id: jobRow.agent_event_id }], rowCount: 1 };
    }
    if (/SELECT[\s\S]*FROM\s+observations/i.test(trimmed)) {
      return { rows: [{ id: 'obs-1', project_id: jobRow.project_id, team_id: jobRow.team_id }], rowCount: 1 };
    }
    if (/UPDATE\s+observation_generation_jobs/i.test(trimmed)) {
      return { rows: [{ ...jobRow, status: 'completed', updated_at: nowIso }], rowCount: 1 };
    }
    if (/INSERT\s+INTO\s+observations/i.test(trimmed)) {
      return {
        rows: [{
          id: 'obs-1',
          project_id: jobRow.project_id,
          team_id: jobRow.team_id,
          server_session_id: null,
          kind: 'discovery',
          content: 'test',
          parsed_observation_index: 0,
          metadata: {},
          created_by_job_id: jobRow.id,
          created_at: nowIso,
          updated_at: nowIso,
        }],
        rowCount: 1,
      };
    }
    if (/INSERT\s+INTO\s+observation_sources/i.test(trimmed)) {
      return {
        rows: [{
          id: 'src-1',
          observation_id: 'obs-1',
          project_id: jobRow.project_id,
          team_id: jobRow.team_id,
          source_type: jobRow.source_type,
          source_id: jobRow.source_id,
          agent_event_id: jobRow.agent_event_id,
          generation_job_id: jobRow.id,
          metadata: {},
          created_at: nowIso,
        }],
        rowCount: 1,
      };
    }
    if (/INSERT\s+INTO\s+observation_generation_job_events/i.test(trimmed)) {
      return {
        rows: [{
          id: 'je-1',
          generation_job_id: jobRow.id,
          event_type: 'completed',
          details: {},
          created_at: nowIso,
        }],
        rowCount: 1,
      };
    }
    if (/INSERT\s+INTO\s+audit_log/i.test(trimmed)) {
      return {
        rows: [{
          id: 'audit-1',
          team_id: jobRow.team_id,
          project_id: jobRow.project_id,
          actor_id: null,
          api_key_id: null,
          action: 'observation.created',
          resource_type: 'observation',
          resource_id: 'obs-1',
          details: {},
          created_at: nowIso,
        }],
        rowCount: 1,
      };
    }
    if (/INSERT\s+INTO\s+usage_events/i.test(trimmed) && params) {
      // params: [id, teamId, projectId, kind, quantity, metadataJson, recordedAt]
      // or [teamId, projectId, kind, quantity, ...] — locate kind and quantity by type
      const kindIdx = params.findIndex(p => p === 'tokens' || p === 'observation');
      if (kindIdx >= 0) {
        usageInserts.push({ kind: String(params[kindIdx]), quantity: Number(params[kindIdx + 1]) });
      }
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };

  const client = {
    query,
    release: () => {},
  };

  const pool = {
    query,
    connect: async () => client,
  } as unknown as pg.Pool;

  return { pool, usageInserts };
}

describe('processGeneratedResponse monthly token cap usage recording', () => {
  it('records token usage for the monthly token cap when MEMINDEX_USAGE_METERING is disabled', async () => {
    ModeManager.getInstance().loadMode('code');
    const prevMetering = process.env.MEMINDEX_USAGE_METERING;
    const prevCap = process.env.MEMINDEX_MONTHLY_TOKEN_CAP;
    delete process.env.MEMINDEX_USAGE_METERING;
    process.env.MEMINDEX_MONTHLY_TOKEN_CAP = '1000';

    const now = new Date();
    const job: ObservationGenerationJob = {
      id: 'job-cap-1',
      projectId: 'proj-1',
      teamId: 'team-1',
      serverSessionId: null,
      sourceType: 'agent_event',
      sourceId: 'evt-1',
      agentEventId: 'evt-1',
      jobType: 'observation_generate_for_event',
      status: 'processing',
      attempts: 1,
      maxAttempts: 3,
      availableAt: now,
      lockedAt: now,
      lockedAtToken: 'tok-1',
      lockedBy: 'worker-1',
      lastError: null,
      resultMetadata: {},
      createdAt: now,
      updatedAt: now,
    };

    const jobRow = {
      id: job.id,
      project_id: job.projectId,
      team_id: job.teamId,
      server_session_id: null,
      source_type: job.sourceType,
      source_id: job.sourceId,
      agent_event_id: job.agentEventId,
      job_type: job.jobType,
      status: 'processing',
      attempts: 1,
      max_attempts: 3,
      available_at: now,
      locked_at: now,
      locked_at_token: 'tok-1',
      locked_by: 'worker-1',
      last_error: null,
      result_metadata: {},
      created_at: now,
      updated_at: now,
    };

    try {
      const { pool, usageInserts } = createFakePool(jobRow);
      const xml = `<observation><type>discovery</type><title>Cap check</title><facts><fact>f</fact></facts></observation>`;
      const outcome = await processGeneratedResponse({
        pool,
        job,
        rawText: xml,
        providerLabel: 'fake',
        modelId: 'fake-1',
        tokensUsed: 999,
      });
      expect(outcome.kind).toBe('completed');
      // Only token usage is recorded; observation counts remain behind MEMINDEX_USAGE_METERING.
      expect(usageInserts).toEqual([{ kind: 'tokens', quantity: 999 }]);
    } finally {
      if (prevMetering === undefined) delete process.env.MEMINDEX_USAGE_METERING;
      else process.env.MEMINDEX_USAGE_METERING = prevMetering;
      if (prevCap === undefined) delete process.env.MEMINDEX_MONTHLY_TOKEN_CAP;
      else process.env.MEMINDEX_MONTHLY_TOKEN_CAP = prevCap;
    }
  });
});
