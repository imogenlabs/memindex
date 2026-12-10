import { describe, expect, it } from 'bun:test';
import type { Request } from 'express';
import { parseGenericJobListingQuery } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import { AppError } from '../../../src/services/server/ErrorHandler.js';

function mockReq(query: Record<string, string | undefined>): Request {
  return { query } as unknown as Request;
}

describe('parseGenericJobListingQuery since bound', () => {
  it('reads an ISO since as the created_at lower bound', () => {
    const parsed = parseGenericJobListingQuery(mockReq({ since: '2026-01-31T08:00:00Z' }));
    expect(parsed.since?.toISOString()).toBe('2026-01-31T08:00:00.000Z');
    const dateOnly = parseGenericJobListingQuery(mockReq({ since: ' 2026-01-31 ' }));
    expect(dateOnly.since?.toISOString()).toBe('2026-01-31T00:00:00.000Z');
  });

  it('leaves since unset when it is omitted or empty', () => {
    expect(parseGenericJobListingQuery(mockReq({})).since).toBeNull();
    expect(parseGenericJobListingQuery(mockReq({ since: '  ' })).since).toBeNull();
  });

  it('rejects a since that is not a date instead of dropping the filter', () => {
    expectInvalidDate(() => parseGenericJobListingQuery(mockReq({ since: 'last-week' })));
    expectInvalidDate(() => parseGenericJobListingQuery(mockReq({ since: '2026-13-45' })));
  });
});

function expectInvalidDate(parse: () => unknown): void {
  let thrown: unknown;
  try {
    parse();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(AppError);
  expect((thrown as AppError).statusCode).toBe(400);
  expect((thrown as AppError).code).toBe('INVALID_DATE');
}
