import { expect, it, spyOn } from 'bun:test';
import { createPostgresPool, withPostgresTransaction, type PostgresPool } from '../../../src/storage/postgres/pool.js';
import { logger } from '../../../src/utils/logger.js';

it('handles repeated idle connection errors with a DB warning instead of throwing', async () => {
  const warn = spyOn(logger, 'warn').mockImplementation(() => {});
  const pool = createPostgresPool({
    connectionString: 'postgres://localhost/unused',
    max: 1,
    idleTimeoutMillis: 1000,
    connectionTimeoutMillis: 1000,
    statementTimeoutMillis: 1000,
    ssl: false,
  });
  try {
    for (const message of ['database restarted', 'connection terminated']) {
      const error = new Error(message);
      expect(() => pool.emit('error', error)).not.toThrow();
      expect(warn).toHaveBeenLastCalledWith('DB', 'Postgres idle connection error', {}, error);
    }
    expect(warn).toHaveBeenCalledTimes(2);
  } finally {
    await pool.end();
    warn.mockRestore();
  }
});

it('preserves the primary failure and discards a connection when rollback fails', async () => {
  const original = new Error('write failed');
  const released: unknown[] = [];
  const queries: string[] = [];
  const pool = { connect: async () => ({
    query: async (sql: string) => { queries.push(sql); if (sql === 'ROLLBACK') throw new Error('connection lost'); },
    release: (discard: unknown) => { released.push(discard); },
  }) } as unknown as PostgresPool;
  await expect(withPostgresTransaction(pool, async () => { throw original; })).rejects.toBe(original);
  expect(queries).toEqual(['BEGIN', 'ROLLBACK']);
  expect(released).toEqual([true]);
});

it('keeps a reusable connection when rollback succeeds', async () => {
  const released: unknown[] = [];
  const original = new Error('application rejected the write');
  const pool = { connect: async () => ({ query: async () => {}, release: (discard: unknown) => released.push(discard) }) } as unknown as PostgresPool;
  await expect(withPostgresTransaction(pool, async () => { throw original; })).rejects.toBe(original);
  expect(released[0]).not.toBe(true);
});
