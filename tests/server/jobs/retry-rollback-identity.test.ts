import { describe, expect, it } from 'bun:test';
import { ServerV1PostgresRoutes } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';

describe('retryGenerationJob rollback identity', () => {
  it('rolls back a held BullMQ job even if updated_at changed from a metadata-only upsert', async () => {
    const jobRow: Record<string, unknown> = {
      id: 'job-1',
      project_id: 'proj-1',
      team_id: 'team-1',
      agent_event_id: 'evt-1',
      source_type: 'agent_event',
      source_id: 'evt-1',
      server_session_id: 'sess-1',
      job_type: 'extract_observation',
      status: 'failed',
      idempotency_key: 'idem-1',
      bullmq_job_id: 'bull-1',
      attempts: 1,
      max_attempts: 3,
      locked_at: null,
      locked_by: null,
      last_error: null,
      payload: { generation_job_id: 'job-1' },
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-01T00:00:00Z'),
      completed_at: null,
      failed_at: new Date('2026-01-01T00:00:00Z'),
      cancelled_at: null,
    };
    let updatedAtEpoch = '1700000000.100000';

    const runQuery = async (sql: string, params: unknown[] = []) => {
      if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('INSERT INTO observation_generation_job_events')) {
        return {
          rows: [{
            id: 'ev-1',
            generation_job_id: 'job-1',
            project_id: 'proj-1',
            team_id: 'team-1',
            event_type: 'queued',
            status_after: 'queued',
            attempt: 1,
            details: {},
            created_at: new Date(),
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT') && sql.includes('FROM observation_generation_jobs')) {
        return { rows: [{ ...jobRow }], rowCount: 1 };
      }
      if (sql.includes("SET status = 'queued'")) {
        jobRow.status = 'queued';
        jobRow.payload = JSON.parse(String(params[3]));
        updatedAtEpoch = '1700000001.200000';
        return { rows: [{ ...jobRow, updated_at_token: updatedAtEpoch }], rowCount: 1 };
      }
      if (sql.includes("SET status = 'failed'")) {
        const expectedToken = String(params[4]);
        const matchesToken = sql.includes("payload->>'retry_attempt_id'")
          ? (jobRow.payload as Record<string, unknown>)?.retry_attempt_id === expectedToken
          : updatedAtEpoch === expectedToken;
        const matchesAttempts = sql.includes('AND attempts = $6')
          ? jobRow.attempts === params[5]
          : true;
        if (jobRow.status === 'queued' && matchesToken && matchesAttempts) {
          jobRow.status = 'failed';
          jobRow.last_error = JSON.parse(String(params[3]));
          return { rows: [{ attempts: jobRow.attempts }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    };

    const fakePool = {
      query: runQuery,
      connect: async () => ({ query: runQuery, release: () => {} }),
    };

    const routes = new ServerV1PostgresRoutes({
      pool: fakePool as never,
      getEventQueue: () => ({
        remove: async () => {
          // Simulate a duplicate event upsert bumping updated_at while keeping status='queued'.
          updatedAtEpoch = '1700000002.300000';
          return false;
        },
        add: async () => {},
        getJob: async () => null,
      }) as never,
    } as never);

    let responseStatus = 200;
    let responseBody: unknown = null;
    const res = {
      status(code: number) {
        responseStatus = code;
        return this;
      },
      json(body: unknown) {
        responseBody = body;
        return this;
      },
    };
    const req = {
      requestId: 'req-1',
      authContext: { teamId: 'team-1', projectId: 'proj-1', apiKeyId: 'key-1', scopes: ['*'] },
    };

    const result = await (routes as unknown as {
      retryGenerationJob: (req: unknown, res: unknown, id: string, teamId: string) => Promise<unknown>;
    }).retryGenerationJob(req, res, 'job-1', 'team-1');

    expect(result).toBeNull();
    expect(responseStatus).toBe(409);
    expect((responseBody as { message?: string })?.message).toContain('still holds');
    expect(jobRow.status).toBe('failed');
  });

  it('skips rollback when a worker already claimed and requeued the job (incrementing attempts)', async () => {
    const jobRow: Record<string, unknown> = {
      id: 'job-2',
      project_id: 'proj-1',
      team_id: 'team-1',
      agent_event_id: 'evt-2',
      source_type: 'agent_event',
      source_id: 'evt-2',
      server_session_id: 'sess-1',
      job_type: 'extract_observation',
      status: 'failed',
      idempotency_key: 'idem-2',
      bullmq_job_id: 'bull-2',
      attempts: 1,
      max_attempts: 3,
      locked_at: null,
      locked_by: null,
      last_error: null,
      payload: { generation_job_id: 'job-2' },
      created_at: new Date('2026-01-01T00:00:00Z'),
      updated_at: new Date('2026-01-01T00:00:00Z'),
      completed_at: null,
      failed_at: new Date('2026-01-01T00:00:00Z'),
      cancelled_at: null,
    };

    const runQuery = async (sql: string, params: unknown[] = []) => {
      if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('INSERT INTO observation_generation_job_events')) {
        return {
          rows: [{
            id: 'ev-2',
            generation_job_id: 'job-2',
            project_id: 'proj-1',
            team_id: 'team-1',
            event_type: 'queued',
            status_after: 'queued',
            attempt: 1,
            details: {},
            created_at: new Date(),
          }],
          rowCount: 1,
        };
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT') && sql.includes('FROM observation_generation_jobs')) {
        return { rows: [{ ...jobRow }], rowCount: 1 };
      }
      if (sql.includes("SET status = 'queued'")) {
        jobRow.status = 'queued';
        jobRow.payload = JSON.parse(String(params[3]));
        return { rows: [{ ...jobRow }], rowCount: 1 };
      }
      if (sql.includes("SET status = 'failed'")) {
        const expectedToken = String(params[4]);
        const matchesToken = (jobRow.payload as Record<string, unknown>)?.retry_attempt_id === expectedToken;
        const matchesAttempts = sql.includes('AND attempts = $6')
          ? jobRow.attempts === params[5]
          : true;
        if (jobRow.status === 'queued' && matchesToken && matchesAttempts) {
          jobRow.status = 'failed';
          jobRow.last_error = JSON.parse(String(params[3]));
          return { rows: [{ attempts: jobRow.attempts }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    };

    const fakePool = {
      query: runQuery,
      connect: async () => ({ query: runQuery, release: () => {} }),
    };

    const routes = new ServerV1PostgresRoutes({
      pool: fakePool as never,
      getEventQueue: () => ({
        remove: async () => {
          // Simulate a worker claiming the newly queued row (attempts 1 -> 2)
          // and requeuing it on a retryable failure while preserving retry_attempt_id.
          jobRow.attempts = 2;
          jobRow.status = 'queued';
          return false;
        },
        add: async () => {},
        getJob: async () => null,
      }) as never,
    } as never);

    let responseStatus = 200;
    const res = {
      status(code: number) {
        responseStatus = code;
        return this;
      },
      json() {
        return this;
      },
    };
    const req = {
      requestId: 'req-2',
      authContext: { teamId: 'team-1', projectId: 'proj-1', apiKeyId: 'key-1', scopes: ['*'] },
    };

    await (routes as unknown as {
      retryGenerationJob: (req: unknown, res: unknown, id: string, teamId: string) => Promise<unknown>;
    }).retryGenerationJob(req, res, 'job-2', 'team-1');

    expect(responseStatus).toBe(200);
    expect(jobRow.status).toBe('queued');
    expect(jobRow.attempts).toBe(2);
  });
});
