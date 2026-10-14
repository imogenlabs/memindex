// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'bun:test';
import { buildServerJobId } from '../../../src/server/jobs/job-id.js';
import {
  SERVER_JOB_QUEUE_NAMES,
  ServerGenerationJobPayloadSchema,
  assertServerGenerationJobPayload,
  laneForSourceType,
} from '../../../src/server/jobs/types.js';
import { ActiveServerGenerationWorkerManager } from '../../../src/server/runtime/ActiveServerGenerationWorkerManager.js';

const validReindex = {
  kind: 'reindex' as const,
  team_id: 'team_1',
  project_id: 'project_1',
  source_type: 'observation_reindex' as const,
  source_id: 'obs_1',
  observation_id: 'obs_1',
  generation_job_id: 'gen_1',
  api_key_id: 'apk_1',
  actor_id: null,
  source_adapter: 'api',
};

describe('reindex lane', () => {
  it('accepts a reindex payload and requires the observation id', () => {
    expect(ServerGenerationJobPayloadSchema.safeParse(validReindex).success).toBe(true);
    const { observation_id, ...rest } = validReindex;
    expect(ServerGenerationJobPayloadSchema.safeParse(rest).success).toBe(false);
    expect(() => assertServerGenerationJobPayload(validReindex)).not.toThrow();
  });

  it('routes each source type to its own lane, with its own queue name', () => {
    expect(laneForSourceType('agent_event')).toBe('event');
    expect(laneForSourceType('session_summary')).toBe('summary');
    expect(laneForSourceType('observation_reindex')).toBe('reindex');
    expect(new Set(Object.values(SERVER_JOB_QUEUE_NAMES)).size).toBe(3);
  });

  it('builds reindex job ids that differ per request and never carry a colon', () => {
    const base = { kind: 'reindex' as const, team_id: 't', project_id: 'p', source_type: 'observation_reindex' };
    const a = buildServerJobId({ ...base, source_id: 'req_a' });
    expect(a.startsWith('rdx_')).toBe(true);
    expect(a).not.toContain(':');
    expect(buildServerJobId({ ...base, source_id: 'req_b' })).not.toBe(a);
  });

  it('starts a worker on every lane, summary and reindex included', async () => {
    const started: string[] = [];
    const lane = { observe: () => {}, getLockDurationMs: () => 60_000 };
    const manager = new ActiveServerGenerationWorkerManager({
      pool: { query: async () => ({ rows: [] }) } as never,
      queueManager: {
        start: (kind: string) => { started.push(kind); },
        getQueue: () => lane,
      } as never,
      provider: {} as never,
    });
    manager.start();
    try {
      expect(started.sort()).toEqual(['event', 'reindex', 'summary']);
    } finally {
      await manager.close();
    }
  });

  it('still runs the reindex lane when no generation provider is configured', async () => {
    const started: string[] = [];
    const lane = { observe: () => {}, getLockDurationMs: () => 60_000 };
    const manager = new ActiveServerGenerationWorkerManager({
      pool: { query: async () => ({ rows: [] }) } as never,
      queueManager: { start: (kind: string) => { started.push(kind); }, getQueue: () => lane } as never,
    });
    manager.start();
    try {
      expect(started).toEqual(['reindex']);
      expect(manager.getHealth().status).toBe('active');
    } finally {
      await manager.close();
    }
  });
});
