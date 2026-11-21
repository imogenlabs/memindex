import { describe, expect, spyOn, test } from 'bun:test';
import { parsePostgresConfig } from '../../../src/storage/postgres/config.js';
import { logger } from '../../../src/utils/logger.js';

describe('Postgres TLS modes', () => {
  const modes = {
    disable: false,
    allow: { rejectUnauthorized: false },
    prefer: { rejectUnauthorized: false },
    require: { rejectUnauthorized: false },
    'verify-ca': { rejectUnauthorized: true },
    'verify-full': { rejectUnauthorized: true },
  };
  for (const [mode, ssl] of Object.entries(modes)) {
    for (const source of ['setting', 'url', 'environment']) {
      test(`${source} honors ${mode}`, () => {
        const env: NodeJS.ProcessEnv = {
          MEMINDEX_SERVER_DATABASE_URL: `postgres://localhost/test${source === 'url' ? `?sslmode=${mode}` : ''}`,
          ...(source === 'setting' ? { MEMINDEX_POSTGRES_SSL: ` ${mode.toUpperCase()} ` } : {}),
          ...(source === 'environment' ? { PGSSLMODE: mode } : {}),
        };
        expect(parsePostgresConfig({ env })?.ssl).toEqual(ssl);
      });
    }
  }
  test('explicit setting wins over URL and environment', () => {
    expect(parsePostgresConfig({ env: {
      MEMINDEX_SERVER_DATABASE_URL: 'postgres://localhost/test?sslmode=disable',
      MEMINDEX_POSTGRES_SSL: 'verify-full', PGSSLMODE: 'disable',
    } })?.ssl).toEqual({ rejectUnauthorized: true });
  });
  test('URL wins over the environment', () => {
    expect(parsePostgresConfig({ env: {
      MEMINDEX_SERVER_DATABASE_URL: 'postgres://localhost/test?sslmode=verify-full',
      PGSSLMODE: 'disable',
    } })?.ssl).toEqual({ rejectUnauthorized: true });
  });
  test('unknown modes produce a warning', () => {
    const warn = spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      expect(parsePostgresConfig({ env: {
        MEMINDEX_SERVER_DATABASE_URL: 'postgres://localhost/test', PGSSLMODE: 'typo',
      } })?.ssl).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
  });
});
