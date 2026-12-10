import { describe, expect, it } from 'bun:test';
import { isPostgresDataException, ServerV1PostgresRoutes } from '../../src/server/routes/v1/ServerV1PostgresRoutes.js';

describe('isPostgresDataException', () => {
  it('matches SQLSTATE class 22 only', () => {
    expect(isPostgresDataException(Object.assign(new Error('x'), { code: '22P05' }))).toBe(true);
    expect(isPostgresDataException(Object.assign(new Error('x'), { code: '22007' }))).toBe(true);
    expect(isPostgresDataException(Object.assign(new Error('x'), { code: '23505' }))).toBe(false);
    expect(isPostgresDataException(Object.assign(new Error('x'), { code: '08006' }))).toBe(false);
    expect(isPostgresDataException(new Error('no code'))).toBe(false);
    expect(isPostgresDataException(null)).toBe(false);
  });

  it('answers 400 without reflecting raw exception text', () => {
    const routes = new ServerV1PostgresRoutes({ pool: {} as never });
    let statusCode = 0;
    let body: unknown = null;
    const res = {
      status(code: number) { statusCode = code; return this; },
      json(payload: unknown) { body = payload; return this; },
    };
    const error = Object.assign(new Error('Two keys collide once NUL is removed: "secretField"'), { code: '22P05' });
    (routes as unknown as { handleDbError: (err: unknown, r: unknown, action: string) => void })
      .handleDbError(error, res, 'event insert');

    expect(statusCode).toBe(400);
    expect(body).toEqual({ error: 'InvalidData', message: 'Invalid data' });
    expect(JSON.stringify(body)).not.toContain('secretField');
  });
});
