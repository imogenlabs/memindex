// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { getMigrations } from 'better-auth/db/migration';
import { betterAuth } from 'better-auth';
import { apiKey } from '@better-auth/api-key';
import { organization } from 'better-auth/plugins';
import { createAuth } from '../../../src/server/auth/auth.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';

describe('team server Better Auth setup', () => {
  const originalBetterAuthUrl = process.env.BETTER_AUTH_URL;
  const originalServerUrl = process.env.MEMINDEX_SERVER_URL;
  let database: Database | undefined;

  afterEach(() => {
    database?.close();
    database = undefined;
    if (originalBetterAuthUrl === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = originalBetterAuthUrl;
    if (originalServerUrl === undefined) delete process.env.MEMINDEX_SERVER_URL;
    else process.env.MEMINDEX_SERVER_URL = originalServerUrl;
  });

  it.each([undefined, 'cm_', 'cmem_'])('issues mi_ keys while accepting existing keys with prefix %s', async (prefix) => {
    process.env.BETTER_AUTH_URL = 'https://auth.example.test';
    database = new Database(':memory:');
    const migrations = await getMigrations({
      database, plugins: [apiKey(), organization({ teams: { enabled: true } })],
    });
    await migrations.runMigrations();
    // Use the previous configuration to create an already-issued key.
    const legacyAuth = betterAuth({ database, baseURL: 'https://auth.example.test', plugins: [apiKey()] });
    const context = await legacyAuth.$context;
    const user = await context.internalAdapter.createUser({
      email: 'key-test@example.test', name: 'Key test', emailVerified: true,
    });
    const existing = await legacyAuth.api.createApiKey({ body: { userId: user.id, prefix } });
    const auth = createAuth(database);
    const created = await auth.api.createApiKey({ body: { userId: user.id } });

    expect(created.key).toStartWith('mi_');
    expect((await auth.api.verifyApiKey({ body: { key: created.key } })).valid).toBe(true);
    expect((await auth.api.verifyApiKey({ body: { key: existing.key } })).valid).toBe(true);
    expect((await auth.api.verifyApiKey({ body: { key: `${existing.key}x` } })).valid).toBe(false);
  });

  it.each([
    ['https://auth.example.test', 'https://server.example.test', 'https://auth.example.test'],
    [undefined, 'https://server.example.test', 'https://server.example.test'],
    [undefined, undefined, undefined],
  ])('serves the auth endpoint with URL precedence %s / %s', async (authUrl, serverUrl, expectedUrl) => {
    if (authUrl === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = authUrl;
    if (serverUrl === undefined) delete process.env.MEMINDEX_SERVER_URL;
    else process.env.MEMINDEX_SERVER_URL = serverUrl;
    database = new Database(':memory:');
    // Better Auth checks the schema as soon as it is constructed. Prepare the
    // disposable database first, including the plugin-owned tables.
    const migrations = await getMigrations({
      database,
      plugins: [apiKey(), organization({ teams: { enabled: true } })],
    });
    await migrations.runMigrations();
    const auth = createAuth(database);
    const baseURL = expectedUrl ?? SettingsDefaultsManager.get('MEMINDEX_SERVER_URL');

    expect(auth.options.baseURL).toBe(baseURL);
    expect(auth.options.basePath).toBe('/api/auth');
    // These APIs must be installed for team setup and key issuance to work.
    expect(auth.api.createOrganization).toBeFunction();
    expect(auth.api.createTeam).toBeFunction();
    expect(auth.api.createApiKey).toBeFunction();
    const response = await auth.handler(new Request(`${baseURL}/api/auth/get-session`));
    expect(response.status).toBe(200);
    expect(await response.json()).toBeNull();
  });
});
