// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type pg from 'pg';
import { bootstrapServerPostgresSchema, createPostgresStorageRepositories, type PostgresStorageRepositories } from '../../../src/storage/postgres/index.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { _resetRedactionConfigCache } from '../../../src/utils/redaction.js';
import { createIsolatedSchema, dropSchema, poolForSchema } from '../../sdk/pg-isolation.js';

const databaseUrl = process.env.MEMINDEX_TEST_POSTGRES_URL;
const key = `sk-${'FixtureKey123'.repeat(3)}`;
const metadata = () => ({ prompt: `Inspect ${key}`, nested: { password: 'fixturePassword123', note: '  keep whitespace\n' }, private: '<private>hidden</private>' });
const redacted = () => ({ prompt: "Inspect <redacted type='openai_key'/>", nested: { password: "<redacted type='generic_password'/>", note: '  keep whitespace\n' }, private: '' });

describe('Postgres capture metadata redaction', () => {
  if (!databaseUrl) {
    it.skip('requires MEMINDEX_TEST_POSTGRES_URL', () => {});
    return;
  }
  let pool: pg.Pool;
  let schema: string;
  let storage: PostgresStorageRepositories;
  let teamId: string;
  let projectId: string;
  let settings: ReturnType<typeof SettingsDefaultsManager.getAllDefaults>;
  let readSettings: ReturnType<typeof spyOn>;

  beforeEach(async () => {
    settings = { ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_REDACT_ENABLED: 'true', MEMINDEX_REDACT_DISABLED_BUILTINS: '' };
    readSettings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => settings);
    _resetRedactionConfigCache();
    schema = await createIsolatedSchema(databaseUrl, 'mi_metadata_redaction');
    pool = poolForSchema(databaseUrl, schema);
    await bootstrapServerPostgresSchema(pool);
    storage = createPostgresStorageRepositories(pool);
    teamId = (await storage.teams.create({ name: 'Redaction team' })).id;
    projectId = (await storage.projects.create({ teamId, name: 'Redaction project' })).id;
  });
  afterEach(async () => {
    readSettings.mockRestore();
    _resetRedactionConfigCache();
    await pool.end();
    await dropSchema(databaseUrl, schema);
  });

  async function writeMetadata() {
    const input = metadata();
    const session = await storage.sessions.create({ projectId, teamId, contentSessionId: crypto.randomUUID(), metadata: input });
    const event = await storage.agentEvents.create({ projectId, teamId, serverSessionId: session.id,
      sourceAdapter: 'api', eventType: 'tool_use', occurredAt: new Date(), metadata: input, payload: input });
    const sessions = await pool.query('SELECT metadata FROM server_sessions WHERE id = $1', [session.id]);
    const events = await pool.query('SELECT metadata, payload FROM agent_events WHERE id = $1', [event.id]);
    expect(input).toEqual(metadata());
    return [sessions.rows[0].metadata, events.rows[0].metadata, events.rows[0].payload];
  }

  it('redacts nested metadata at direct session and event writes without changing other text', async () => {
    expect(await writeMetadata()).toEqual([redacted(), redacted(), redacted()]);
  });

  it('honors a disabled builtin while always stripping private tags', async () => {
    settings.MEMINDEX_REDACT_DISABLED_BUILTINS = 'openai_key';
    _resetRedactionConfigCache();
    const expected = { ...redacted(), prompt: metadata().prompt };
    expect(await writeMetadata()).toEqual([expected, expected, expected]);
  });

  it('honors disabled redaction while always stripping private tags', async () => {
    settings.MEMINDEX_REDACT_ENABLED = 'false';
    _resetRedactionConfigCache();
    const expected = { ...metadata(), private: '' };
    expect(await writeMetadata()).toEqual([expected, expected, expected]);
  });

  it('applies custom redaction once to tagged session and event fields', async () => {
    settings.MEMINDEX_REDACT_CUSTOM_PATTERNS = JSON.stringify([{ name: 'token', regex: 'token' }]);
    _resetRedactionConfigCache();
    const input = { note: 'Public <private>hidden</private> token' };
    const session = await storage.sessions.create({ projectId, teamId, metadata: input });
    const event = await storage.agentEvents.create({ projectId, teamId, sourceAdapter: 'api',
      eventType: 'tool_use', occurredAt: new Date(), metadata: input, payload: input });
    const expected = { note: "Public  <redacted type='token'/>" };
    expect(session.metadata).toEqual(expected);
    expect(event.metadata).toEqual(expected);
    expect(event.payload).toEqual(expected);
    expect(input.note).toBe('Public <private>hidden</private> token');
  });
});
