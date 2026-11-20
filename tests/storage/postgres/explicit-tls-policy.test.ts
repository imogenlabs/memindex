import { expect, test } from 'bun:test';
import pg from 'pg';
import { parsePostgresConfig } from '../../../src/storage/postgres/config.js';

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
