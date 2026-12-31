import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { PostgresAgentEventsRepository } from '../../src/storage/postgres/agent-events.js';
import type { PostgresQueryable } from '../../src/storage/postgres/utils.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';

const BARE_SECRET = 'k3Jx9QpLm2VbN7tRzW4yHc8D';

function createMockQueryable() {
  const insertedPayloads: unknown[] = [];
  const client: PostgresQueryable = {
    async query(sql: string, params?: unknown[]) {
      if (sql.includes('FROM projects')) {
        return { rows: [{ id: 'proj-1' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO agent_events')) {
        const payload = JSON.parse(String(params?.[9] ?? '{}'));
        insertedPayloads.push(payload);
        return {
          rows: [{
            id: params?.[0] ?? 'evt-1',
            project_id: params?.[1] ?? 'proj-1',
            team_id: params?.[2] ?? 'team-1',
            server_session_id: params?.[3] ?? null,
            source_adapter: params?.[4] ?? 'hook',
            source_event_id: params?.[5] ?? null,
            idempotency_key: params?.[6] ?? 'key-1',
            event_type: params?.[7] ?? 'tool_use',
            platform_source: params?.[8] ?? 'claude',
            payload,
            metadata: JSON.parse(String(params?.[10] ?? '{}')),
            occurred_at: new Date(),
            received_at: new Date(),
            created_at: new Date(),
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return { client, insertedPayloads };
}

describe('PostgresAgentEventsRepository credential-reader redaction', () => {
  let loadSpy: ReturnType<typeof spyOn>;

  function useSettings(overrides: Record<string, string>): void {
    loadSpy?.mockRestore();
    loadSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      ...overrides,
    }));
    _resetRedactionConfigCache();
  }

  beforeEach(() => {
    useSettings({});
  });

  afterEach(() => {
    loadSpy.mockRestore();
    _resetRedactionConfigCache();
  });

  it('redacts bare credential-reader tool_response before persisting tool_use events', async () => {
    const { client, insertedPayloads } = createMockQueryable();
    const repo = new PostgresAgentEventsRepository(client);

    await repo.create({
      projectId: 'proj-1',
      teamId: 'team-1',
      sourceAdapter: 'claude-code-compat',
      eventType: 'tool_use',
      platformSource: 'claude',
      payload: {
        tool_name: 'Bash',
        tool_input: { command: 'op read op://vault/item/password' },
        tool_response: { stdout: BARE_SECRET },
      },
      occurredAt: new Date(),
    });

    expect(insertedPayloads).toHaveLength(1);
    const stored = insertedPayloads[0] as Record<string, unknown>;
    expect(stored.tool_response).toBe("<redacted type='credential_reader_output'/>");
    expect(JSON.stringify(stored)).not.toContain(BARE_SECRET);
  });

  it.each([
    ['whole', JSON.stringify({ command: 'op read "op://vault/item/password"', description: 'read it' })],
    ['cut short', JSON.stringify({ command: 'op read "op://vault/item/password"', description: 'x'.repeat(50) }).slice(0, 80)],
    ['cut inside the command', '{"command":"op read \\"op://vault/it'],
    ['plain text', 'op read op://vault/item/password'],
  ])('redacts the response when the tool input arrives as text: %s', async (_name, toolInput) => {
    const { client, insertedPayloads } = createMockQueryable();
    await new PostgresAgentEventsRepository(client).create({
      projectId: 'proj-1', teamId: 'team-1', sourceAdapter: 'eve', eventType: 'tool_use', platformSource: 'eve',
      payload: { tool_name: 'bash', tool_input: toolInput, tool_response: BARE_SECRET }, occurredAt: new Date(),
    });
    expect((insertedPayloads[0] as Record<string, unknown>).tool_response).toBe("<redacted type='credential_reader_output'/>");
  });

  it('preserves tool_response for non-credential-reader commands', async () => {
    const { client, insertedPayloads } = createMockQueryable();
    const repo = new PostgresAgentEventsRepository(client);

    await repo.create({
      projectId: 'proj-1',
      teamId: 'team-1',
      sourceAdapter: 'hook',
      eventType: 'tool_use',
      platformSource: 'claude',
      payload: {
        tool_name: 'Bash',
        tool_input: { command: 'git status' },
        tool_response: { stdout: 'On branch main' },
      },
      occurredAt: new Date(),
    });

    const stored = insertedPayloads[0] as Record<string, unknown>;
    expect(stored.tool_response).toEqual({ stdout: 'On branch main' });
  });

  it('preserves tool_response when redaction is disabled', async () => {
    useSettings({ MEMINDEX_REDACT_ENABLED: 'false' });
    const { client, insertedPayloads } = createMockQueryable();
    const repo = new PostgresAgentEventsRepository(client);

    await repo.create({
      projectId: 'proj-1',
      teamId: 'team-1',
      sourceAdapter: 'hook',
      eventType: 'tool_use',
      platformSource: 'claude',
      payload: {
        tool_name: 'Bash',
        tool_input: { command: 'gh auth token' },
        tool_response: BARE_SECRET,
      },
      occurredAt: new Date(),
    });

    const stored = insertedPayloads[0] as Record<string, unknown>;
    expect(stored.tool_response).toBe(BARE_SECRET);
  });

  it('redacts tool_response when tool_input is a JSON-serialized credential-reader command', async () => {
    const { client, insertedPayloads } = createMockQueryable();
    const repo = new PostgresAgentEventsRepository(client);

    await repo.create({
      projectId: 'proj-1',
      teamId: 'team-1',
      sourceAdapter: 'hook',
      eventType: 'tool_use',
      platformSource: 'claude',
      payload: {
        tool_name: 'Bash',
        tool_input: JSON.stringify({ command: 'op read op://vault/item/password' }),
        tool_response: BARE_SECRET,
      },
      occurredAt: new Date(),
    });

    const stored = insertedPayloads[0] as Record<string, unknown>;
    expect(stored.tool_response).toBe("<redacted type='credential_reader_output'/>");
    expect(JSON.stringify(stored)).not.toContain(BARE_SECRET);
  });

  it('redacts tool_response conservatively when serialized shell tool_input is truncated or unparseable', async () => {
    const { client, insertedPayloads } = createMockQueryable();
    const repo = new PostgresAgentEventsRepository(client);

    await repo.create({
      projectId: 'proj-1',
      teamId: 'team-1',
      sourceAdapter: 'hook',
      eventType: 'tool_use',
      platformSource: 'claude',
      payload: {
        tool_name: 'Bash',
        tool_input: '{"command":"op read op://vault/item/pass…[memindex truncated]',
        tool_response: BARE_SECRET,
      },
      occurredAt: new Date(),
    });

    const stored = insertedPayloads[0] as Record<string, unknown>;
    expect(stored.tool_response).toBe("<redacted type='credential_reader_output'/>");
    expect(JSON.stringify(stored)).not.toContain(BARE_SECRET);
  });

  it('preserves tool_response for serialized non-credential-reader shell tool_input', async () => {
    const { client, insertedPayloads } = createMockQueryable();
    const repo = new PostgresAgentEventsRepository(client);

    await repo.create({
      projectId: 'proj-1',
      teamId: 'team-1',
      sourceAdapter: 'hook',
      eventType: 'tool_use',
      platformSource: 'claude',
      payload: {
        tool_name: 'Bash',
        tool_input: JSON.stringify({ command: 'git status' }),
        tool_response: 'On branch main',
      },
      occurredAt: new Date(),
    });

    const stored = insertedPayloads[0] as Record<string, unknown>;
    expect(stored.tool_response).toBe('On branch main');
  });
});
