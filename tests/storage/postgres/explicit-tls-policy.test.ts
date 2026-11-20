import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { parsePostgresConfig } from '../../../src/storage/postgres/config.js';
import { parsePostgresConfig as mainConfig } from './main-config.fixture.js';
import { createPostgresPool } from '../../../src/storage/postgres/pool.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

function driverConfig(url: string, mode: string) {
  const config = parsePostgresConfig({ env: { MEMINDEX_SERVER_DATABASE_URL: url, MEMINDEX_POSTGRES_SSL: mode } })!;
  const client = new pg.Client({ connectionString: config.connectionString, ssl: config.ssl });
  return { config, parameters: (client as unknown as { connectionParameters: { ssl: unknown; host: string; database: string } }).connectionParameters };
}

test('driver cannot downgrade explicit verification from URL flags', () => {
  const { config, parameters } = driverConfig('postgres://localhost/test?sslmode=disable&ssl=false&uselibpqcompat=true&application_name=notes', 'verify-full');
  expect(parameters.ssl).not.toBe(false);
  expect((parameters.ssl as { rejectUnauthorized?: boolean }).rejectUnauthorized).not.toBe(false);
  expect(new URL(config.connectionString).searchParams.get('application_name')).toBe('notes');
});
test('driver honors an explicit unverified connection over verified URL mode', () => {
  expect(driverConfig('postgres://localhost/test?sslmode=verify-full', 'require').parameters.ssl).toEqual({ rejectUnauthorized: false });
});
test('driver honors explicit disable', () => {
  expect(driverConfig('postgres://localhost/test?sslmode=require', 'disable').parameters.ssl).toBe(false);
});
test('unknown override leaves the original URL verification intact', () => {
  const url = 'postgres://localhost/test?sslmode=verify-full';
  const { config, parameters } = driverConfig(url, 'typo');
  expect(config.connectionString).toBe(url);
  expect(parameters.ssl).not.toBe(false);
});
test('hostless and relative URL authorities survive rewriting', () => {
  for (const url of ['postgres://reader@/test?sslmode=disable', 'postgres:///test?sslmode=disable']) {
    const { parameters } = driverConfig(url, 'verify-full');
    expect(parameters.database).toBe('test');
    expect(parameters.ssl).not.toBe(false);
    expect((parameters.ssl as { rejectUnauthorized?: boolean }).rejectUnauthorized).not.toBe(false);
  }
});
test('certificate query parameters remain available to the driver', () => {
  const config = parsePostgresConfig({ env: {
    MEMINDEX_SERVER_DATABASE_URL: 'postgres://localhost/test?sslmode=disable&sslrootcert=%2Fprivate%2Fca.pem&sslcert=%2Fprivate%2Fclient.pem',
    MEMINDEX_POSTGRES_SSL: 'verify-ca',
  } })!;
  expect(new URL(config.connectionString).searchParams.get('sslmode')).toBe('verify-full');
  expect(new URL(config.connectionString).searchParams.get('sslrootcert')).toBe('/private/ca.pem');
  expect(new URL(config.connectionString).searchParams.get('sslcert')).toBe('/private/client.pem');
});

// Loading these files through pg proves certificate options survive its URL parser.
const scratch = mkdtempSync(join(tmpdir(), 'memindex-pg-tls-'));
for (const name of ['ca', 'cert', 'key']) writeFileSync(join(scratch, name), `fixture-${name}`);
afterAll(() => removeTree(scratch, tmpdir()));
const certificates = new URLSearchParams({
  sslrootcert: join(scratch, 'ca'), sslcert: join(scratch, 'cert'), sslkey: join(scratch, 'key'),
  application_name: 'notes',
});

function effectiveDriverConfig(env: NodeJS.ProcessEnv, parse = parsePostgresConfig) {
  const config = parse({ env })!;
  const pool = createPostgresPool(config);
  // Pool constructs a Client from these options on its first connection. No socket is opened.
  const client = new pg.Client(pool.options);
  const parameters = (client as unknown as { connectionParameters: {
    ssl: false | { rejectUnauthorized?: boolean; ca?: string; cert?: string; key?: string };
    host: string; database: string; application_name: string;
  } }).connectionParameters;
  expect((new pg.Client(config) as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl).toEqual(parameters.ssl);
  void pool.end();
  return { config, parameters };
}

for (const source of ['setting', 'url', 'environment']) {
  for (const [mode, verify] of Object.entries({ disable: null, allow: false, prefer: false, require: false, 'verify-ca': true, 'verify-full': true })) {
    test(`pg Pool/Client enforce ${source} ${mode} without URL certificates`, () => {
      const { parameters } = effectiveDriverConfig({
        MEMINDEX_SERVER_DATABASE_URL: `postgres://localhost/test${source === 'url' ? `?sslmode=${mode}` : ''}`,
        ...(source === 'setting' ? { MEMINDEX_POSTGRES_SSL: mode } : {}),
        ...(source === 'environment' ? { PGSSLMODE: mode } : {}),
      });
      if (verify === null) expect(parameters.ssl).toBe(false);
      else expect((parameters.ssl as { rejectUnauthorized?: boolean }).rejectUnauthorized ?? true).toBe(verify);
    });
    test(`pg Pool/Client enforce ${source} ${mode} with URL certificates`, () => {
      const params = new URLSearchParams(certificates);
      if (source === 'url') params.set('sslmode', ` ${mode.toUpperCase()} `);
      else params.set('ssl', 'true'); // Certificates and this flag otherwise replace the supplied ssl policy.
      params.set('uselibpqcompat', 'true');
      const env = {
        MEMINDEX_SERVER_DATABASE_URL: `postgres://localhost/test?${params}`,
        ...(source === 'setting' ? { MEMINDEX_POSTGRES_SSL: mode, PGSSLMODE: 'disable' } : {}),
        ...(source === 'environment' ? { PGSSLMODE: ` ${mode.toUpperCase()} ` } : {}),
      };
      const { parameters } = effectiveDriverConfig(env);
      if (verify === null) expect(parameters.ssl).toBe(false);
      else {
        const ssl = parameters.ssl as Exclude<typeof parameters.ssl, false>;
        expect(ssl.rejectUnauthorized ?? true).toBe(verify);
        expect(ssl.ca).toBe('fixture-ca');
        expect(ssl.cert).toBe('fixture-cert');
        expect(ssl.key).toBe('fixture-key');
      }
      expect(parameters.application_name).toBe('notes');
    });
  }
}

test('pg keeps the plain Docker-network URL identical to origin/main with no TLS settings', () => {
  const env = { MEMINDEX_SERVER_DATABASE_URL: 'postgres://postgres:postgres@postgres/memindex' };
  const previous = effectiveDriverConfig(env, mainConfig);
  const current = effectiveDriverConfig(env);
  expect(current.config.connectionString).toBe(env.MEMINDEX_SERVER_DATABASE_URL);
  expect(current.parameters).toEqual(previous.parameters);
  expect(current.parameters.ssl).toBe(false);
  expect(current.parameters.host).toBe('postgres');
  expect(current.parameters.database).toBe('memindex');
});

for (const url of ['postgres://reader@/test?sslmode=require', 'postgres:///test?sslmode=require']) {
  test(`pg honors require in hostless URL ${url}`, () => {
    expect(effectiveDriverConfig({ MEMINDEX_SERVER_DATABASE_URL: url }).parameters.ssl).toEqual({ rejectUnauthorized: false });
  });
}
for (const url of ['postgres://reader@/test', 'postgres:///test', '/tmp/postgres test']) {
  test(`pg honors environment require for socket connection ${url}`, () => {
    expect(effectiveDriverConfig({ MEMINDEX_SERVER_DATABASE_URL: url, PGSSLMODE: 'require' }).parameters.ssl).toEqual({ rejectUnauthorized: false });
  });
}
