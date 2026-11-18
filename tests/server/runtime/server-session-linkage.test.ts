import { describe, expect, it } from 'bun:test';
import { ServerV1PostgresRoutes } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import { DisabledServerQueueManager } from '../../../src/server/runtime/types.js';
import type { CreatePostgresAgentEventInput } from '../../../src/storage/postgres/agent-events.js';
import type { PostgresPool } from '../../../src/storage/postgres/pool.js';

describe('ServerV1PostgresRoutes content session linkage', () => {
  it('applies cached platform-scoped contentSessionId lookups to batch inputs', async () => {
    const calls: Array<{ text: string; values?: unknown[] }> = [];
    const pool = {
      async query(text: string, values?: unknown[]) {
        calls.push({ text, values });
        const key = JSON.stringify(values);
        const rowsByKey = new Map([
          [JSON.stringify(['team-1', 'project-1', false, null, 'shared-content', true, 'cursor']), [{ id: 'cursor-session', project_id: 'project-1' }]],
          [JSON.stringify(['team-1', 'project-1', false, null, 'shared-content', true, 'codex']), [{ id: 'codex-session', project_id: 'project-1' }]],
        ]);
        return {
          command: 'SELECT',
          rowCount: rowsByKey.get(key)?.length ?? 0,
          oid: 0,
          fields: [],
          rows: rowsByKey.get(key) ?? [],
        };
      },
    } as unknown as PostgresPool;
    const routes = new ServerV1PostgresRoutes({
      pool,
      queueManager: new DisabledServerQueueManager('unit test'),
    });
    const inputs = [
      createInput({ platformSource: 'cursor', payload: { index: 1 } }),
      createInput({ platformSource: 'cursor', payload: { index: 2 } }),
      createInput({ platformSource: 'codex', payload: { index: 3 } }),
      createInput({ contentSessionId: 'missing-content', platformSource: 'cursor', payload: { index: 4 } }),
    ];

    await (routes as unknown as {
      applyContentSessionLinks(
        inputs: CreatePostgresAgentEventInput[],
        rawBodies: unknown[],
        teamId: string,
        allowProjectRouting: boolean,
      ): Promise<void>;
    }).applyContentSessionLinks(
      inputs,
      [
        { platformSource: 'Cursor' },
        { platformSource: 'cursor-cli' },
        { platformSource: 'Codex CLI' },
        { platformSource: 'cursor' },
      ],
      'team-1',
      false,
    );

    expect(inputs.map(input => input.serverSessionId ?? null)).toEqual([
      'cursor-session',
      'cursor-session',
      'codex-session',
      null,
    ]);
    expect(calls).toHaveLength(3);
    expect(calls.map(call => call.values)).toEqual([
      ['team-1', 'project-1', false, null, 'shared-content', true, 'cursor'],
      ['team-1', 'project-1', false, null, 'shared-content', true, 'codex'],
      ['team-1', 'project-1', false, null, 'missing-content', true, 'cursor'],
    ]);
    expect(inputs.map(input => input.projectId)).toEqual(Array(4).fill('project-1'));
  });

  it('distinguishes omitted platformSource from explicit null for contentSessionId lookup', async () => {
    const calls: Array<{ values?: unknown[] }> = [];
    const pool = {
      async query(_text: string, values?: unknown[]) {
        calls.push({ values });
        const key = JSON.stringify(values);
        const rowsByKey = new Map([
          [JSON.stringify(['team-1', 'project-1', false, null, 'shared-content', true, null]), [{ id: 'legacy-session', project_id: 'project-1' }]],
          [JSON.stringify(['team-1', 'project-1', false, null, 'shared-content', false, null]), [{ id: 'latest-any-platform-session', project_id: 'project-1' }]],
        ]);
        return {
          command: 'SELECT',
          rowCount: rowsByKey.get(key)?.length ?? 0,
          oid: 0,
          fields: [],
          rows: rowsByKey.get(key) ?? [],
        };
      },
    } as unknown as PostgresPool;
    const routes = new ServerV1PostgresRoutes({
      pool,
      queueManager: new DisabledServerQueueManager('unit test'),
    });
    const inputs = [
      createInput({ platformSource: null, payload: { index: 1 } }),
      createInput({ platformSource: null, payload: { index: 2 } }),
    ];

    await (routes as unknown as {
      applyContentSessionLinks(
        inputs: CreatePostgresAgentEventInput[],
        rawBodies: unknown[],
        teamId: string,
        allowProjectRouting: boolean,
      ): Promise<void>;
    }).applyContentSessionLinks(
      inputs,
      [
        { platformSource: null },
        {},
      ],
      'team-1',
      false,
    );

    expect(inputs.map(input => input.serverSessionId ?? null)).toEqual([
      'legacy-session',
      'latest-any-platform-session',
    ]);
    expect(calls.map(call => call.values)).toEqual([
      ['team-1', 'project-1', false, null, 'shared-content', true, null],
      ['team-1', 'project-1', false, null, 'shared-content', false, null],
    ]);
  });

  describe('resolveMemorySessionLink', () => {
    const routesWith = (pool: unknown) =>
      new ServerV1PostgresRoutes({
        pool: pool as PostgresPool,
        queueManager: new DisabledServerQueueManager('unit test'),
      }) as unknown as {
        resolveMemorySessionLink(input: {
          serverSessionId: string | null;
          contentSessionId: string | null;
          projectId: string;
          teamId: string;
          allowProjectRouting: boolean;
          platformSource?: string | null;
        }): Promise<{ id: string; projectId: string; project: string | null } | null>;
      };

    const okPool = (rows: Array<{ id: string; project_id: string; project: string | null }>) => {
      const calls: unknown[][] = [];
      return {
        pool: {
          async query(_text: string, values?: unknown[]) {
            calls.push(values ?? []);
            return { command: 'SELECT', rowCount: rows.length, oid: 0, fields: [], rows };
          },
        },
        calls,
      };
    };

    it('prefers an explicit serverSessionId after validating its scope', async () => {
      const { pool, calls } = okPool([{ id: 'explicit-session', project_id: 'project-1', project: 'this-repo' }]);
      const linked = await routesWith(pool).resolveMemorySessionLink({
        serverSessionId: 'explicit-session',
        contentSessionId: 'content-1',
        projectId: 'project-1',
        teamId: 'team-1',
        allowProjectRouting: false,
      });
      expect(linked).toEqual({ id: 'explicit-session', projectId: 'project-1', project: 'this-repo' });
      expect(calls).toEqual([['team-1', 'project-1', false, 'explicit-session', 'content-1', false, null]]);
    });

    it('resolves contentSessionId when serverSessionId is absent', async () => {
      const { pool, calls } = okPool([{ id: 'resolved-session', project_id: 'project-1', project: null }]);
      const linked = await routesWith(pool).resolveMemorySessionLink({
        serverSessionId: null,
        contentSessionId: 'content-1',
        projectId: 'project-1',
        teamId: 'team-1',
        allowProjectRouting: false,
      });
      expect(linked).toEqual({ id: 'resolved-session', projectId: 'project-1', project: null });
      expect(calls).toEqual([['team-1', 'project-1', false, null, 'content-1', false, null]]);
    });

    it('stores unlinked when neither id is supplied', async () => {
      const { pool, calls } = okPool([]);
      const linked = await routesWith(pool).resolveMemorySessionLink({
        serverSessionId: null,
        contentSessionId: null,
        projectId: 'project-1',
        teamId: 'team-1',
        allowProjectRouting: false,
      });
      expect(linked).toBeNull();
      expect(calls).toHaveLength(0);
    });


    it('carries the platform scope into the lookup', async () => {
      const calls: unknown[][] = [];
      const pool = {
        async query(_text: string, values?: unknown[]) {
          calls.push(values ?? []);
          return { command: 'SELECT', rowCount: 1, oid: 0, fields: [], rows: [{ id: 'scoped-session', project_id: 'project-1', project: null }] };
        },
      };
      const linked = await routesWith(pool).resolveMemorySessionLink({
        serverSessionId: null,
        contentSessionId: 'shared-content',
        projectId: 'project-1',
        teamId: 'team-1',
        allowProjectRouting: false,
        platformSource: 'cursor',
      });
      expect(linked).toEqual({ id: 'scoped-session', projectId: 'project-1', project: null });
      expect(calls).toEqual([['team-1', 'project-1', false, null, 'shared-content', true, 'cursor']]);
    });

    it('distinguishes an omitted platformSource from an explicit null', async () => {
      const seen: unknown[][] = [];
      const pool = {
        async query(_text: string, values?: unknown[]) {
          seen.push(values ?? []);
          return { command: 'SELECT', rowCount: 0, oid: 0, fields: [], rows: [] };
        },
      };
      const routes = routesWith(pool);
      await routes.resolveMemorySessionLink({
        serverSessionId: null, contentSessionId: 'c', projectId: 'p', teamId: 't', allowProjectRouting: false,
      });
      await routes.resolveMemorySessionLink({
        serverSessionId: null, contentSessionId: 'c', projectId: 'p', teamId: 't', allowProjectRouting: false, platformSource: null,
      });
      expect(seen).toHaveLength(2);
      expect(JSON.stringify(seen[0])).not.toBe(JSON.stringify(seen[1]));
    });

    it('never fails the write when the lookup throws', async () => {
      const pool = {
        async query() {
          throw new Error('connection reset');
        },
      };
      const linked = await routesWith(pool).resolveMemorySessionLink({
        serverSessionId: null,
        contentSessionId: 'content-1',
        projectId: 'project-1',
        teamId: 'team-1',
        allowProjectRouting: false,
      });
      expect(linked).toBeNull();
    });
  });
});

function createInput(overrides: Partial<CreatePostgresAgentEventInput> = {}): CreatePostgresAgentEventInput {
  return {
    projectId: 'project-1',
    teamId: 'team-1',
    contentSessionId: 'shared-content',
    sourceAdapter: 'api',
    eventType: 'tool_use',
    platformSource: null,
    payload: {},
    occurredAt: new Date('2026-06-29T19:00:00.000Z'),
    ...overrides,
  };
}
