import { expect, it, spyOn } from 'bun:test';
import { createPostgresPool } from '../../../src/storage/postgres/pool.js';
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
