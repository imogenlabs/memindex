import { describe, expect, it } from 'bun:test';
import { IngestEventsService } from '../../src/server/services/IngestEventsService.js';
import { EndSessionService } from '../../src/server/services/EndSessionService.js';
import { TeamServerPoolFixture } from './generation/team-server-pool-fixture.js';

const eventInput = (id: string) => ({
  id, projectId: 'project-a', teamId: 'team-a', serverSessionId: 'session-a',
  sourceAdapter: 'hooks', sourceEventId: id, eventType: 'tool_use',
  payload: { tool: 'Read', result: 'public <private>secret</private>' }, occurredAt: new Date(123456),
});
const identity = { apiKeyId: 'key-a', actorId: 'actor-a', sourceAdapter: 'hooks', requestId: 'request-a' };

describe('team server ingest orchestration', () => {
  it('commits event, outbox and lifecycle before publishing the persisted, scoped payload', async () => {
    const db = new TeamServerPoolFixture();
    const published: unknown[] = [];
    const service = new IngestEventsService({
      pool: db.pool,
      resolveEventQueue: () => ({ add: async (id, payload) => {
        expect(db.statements.at(-1)).toBe('COMMIT');
        expect(db.releases).toBe(1);
        published.push({ id, payload });
      } }),
    });
    const result = await service.ingestOne(eventInput('event-a'), identity);
    expect(result.enqueueState).toBe('enqueued');
    expect(db.rows('agent_events')[0]!.payload.result).toBe('public');
    expect(db.rows('observation_generation_job_events')[0]).toMatchObject({ event_type: 'queued', status_after: 'queued' });
    expect(published).toEqual([{ id: result.outbox!.bullmqJobId, payload: result.outbox!.payload }]);
    expect(result.outbox!.payload).toMatchObject({
      generation_job_id: result.outbox!.id, agent_event_id: 'event-a', team_id: 'team-a',
      project_id: 'project-a', api_key_id: 'key-a', actor_id: 'actor-a', request_id: 'request-a',
    });
  });

  it.each(['absent', 'failed'] as const)('keeps a durable queued batch when the queue is %s', async queueState => {
    const db = new TeamServerPoolFixture();
    const service = new IngestEventsService({ pool: db.pool, resolveEventQueue: () => queueState === 'absent'
      ? null : { add: async () => { throw new Error('queue unavailable'); } } });
    const results = await service.ingestBatch([eventInput('event-a'), eventInput('event-b')]);
    expect(results.map(row => row.enqueueState)).toEqual(['queued_only', 'queued_only']);
    expect(db.rows('agent_events')).toHaveLength(2);
    expect(db.rows('observation_generation_jobs')).toHaveLength(2);
    expect(db.rows('observation_generation_jobs').every(row => row.status === 'queued')).toBe(true);
    expect(db.statements.filter(sql => sql === 'COMMIT')).toHaveLength(1);
  });

  it('stores a batch without generation when requested', async () => {
    const db = new TeamServerPoolFixture();
    const service = new IngestEventsService({ pool: db.pool, resolveEventQueue: () => { throw new Error('must not resolve queue'); } });
    const results = await service.ingestBatch([eventInput('event-a'), eventInput('event-b')], { generate: false });
    expect(results.map(row => [row.outbox, row.enqueueState])).toEqual([[null, 'skipped'], [null, 'skipped']]);
    expect(db.rows('agent_events')).toHaveLength(2);
    expect(db.rows('observation_generation_jobs')).toEqual([]);
  });

  it('rolls back the event and never publishes when outbox persistence fails', async () => {
    const db = new TeamServerPoolFixture();
    db.failInsert = 'observation_generation_jobs';
    let queueResolved = false;
    const service = new IngestEventsService({ pool: db.pool, resolveEventQueue: () => { queueResolved = true; return null; } });
    await expect(service.ingestOne(eventInput('event-a'))).rejects.toThrow('injected');
    expect(db.rows('agent_events')).toEqual([]);
    expect(db.statements.at(-1)).toBe('ROLLBACK');
    expect(db.releases).toBe(1);
    expect(queueResolved).toBe(false);
  });
});

describe('team server session-end orchestration', () => {
  const input = { sessionId: 'session-a', projectId: 'project-a', teamId: 'team-a', ...identity };

  it('ends once, reuses the summary outbox on repeat and publishes after commit', async () => {
    const db = new TeamServerPoolFixture();
    const published: unknown[] = [];
    const service = new EndSessionService({ pool: db.pool, resolveSummaryQueue: () => ({ add: async (id, payload) => {
      expect(db.statements.at(-1)).toBe('COMMIT');
      published.push({ id, payload });
    } }) });
    const first = await service.end(input);
    const second = await service.end(input);
    expect(first.enqueueState).toBe('enqueued');
    expect(second.session!.endedAtEpoch).toBe(first.session!.endedAtEpoch);
    expect(second.outbox!.id).toBe(first.outbox!.id);
    expect(db.rows('observation_generation_jobs')).toHaveLength(1);
    expect(published[0]).toEqual(published[1]);
    expect(first.outbox!.payload).toMatchObject({
      kind: 'summary', server_session_id: 'session-a', generation_job_id: first.outbox!.id,
      project_id: 'project-a', team_id: 'team-a', api_key_id: 'key-a', actor_id: 'actor-a',
    });
  });

  it('returns skipped for a missing or foreign session without creating a job', async () => {
    const db = new TeamServerPoolFixture();
    const service = new EndSessionService({ pool: db.pool, resolveSummaryQueue: () => { throw new Error('must not publish'); } });
    for (const overrides of [{ sessionId: 'missing' }, { projectId: 'project-b' }]) {
      expect(await service.end({ ...input, ...overrides })).toEqual({ session: null, outbox: null, enqueueState: 'skipped' });
    }
    expect(db.rows('observation_generation_jobs')).toEqual([]);
    expect(db.rows('server_sessions')[0]!.ended_at).toBeNull();
  });

  it.each(['absent', 'failed'] as const)('preserves the summary for reconciliation when the queue is %s', async state => {
    const db = new TeamServerPoolFixture();
    const service = new EndSessionService({ pool: db.pool, resolveSummaryQueue: () => state === 'absent'
      ? null : { add: async () => { throw new Error('queue unavailable'); } } });
    expect((await service.end(input)).enqueueState).toBe('queued_only');
    expect(db.rows('server_sessions')[0]!.ended_at).toBeInstanceOf(Date);
    expect(db.rows('observation_generation_jobs')[0]!.status).toBe('queued');
  });
});
