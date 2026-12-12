import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Request, Response } from 'express';
import { parseGenericJobListingQuery, parseJobListingQuery } from '../../../src/server/routes/v1/ServerV1PostgresRoutes.js';
import { AppError, errorHandler } from '../../../src/services/server/ErrorHandler.js';

function mockReq(query: Record<string, unknown>): Request {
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

  it('formats invalid since errors as AppError with code INVALID_DATE matching docs/server-api.md', () => {
    let thrown: unknown;
    try {
      parseGenericJobListingQuery(mockReq({ since: '8640000000000001' }));
    } catch (error) {
      thrown = error;
    }
    let statusCode = 0;
    let body: Record<string, unknown> = {};
    const res = {
      status(code: number) { statusCode = code; return res; },
      json(payload: Record<string, unknown>) { body = payload; return res; },
    } as unknown as Response;
    errorHandler(thrown as AppError, { method: 'GET', path: '/v1/jobs' } as Request, res, () => {});
    expect(statusCode).toBe(400);
    expect(body.error).toBe('AppError');
    expect(body.code).toBe('INVALID_DATE');

    const doc = readFileSync(resolve(import.meta.dir, '../../../docs/server-api.md'), 'utf8');
    const row = doc.split('\n').find(line => line.startsWith('| Invalid `since` value. |'));
    expect(row).toContain('`error: "AppError"`');
    expect(row).toContain('`code: "INVALID_DATE"`');
  });

  it('rejects an unknown status or source_type instead of dropping the filter', () => {
    expectInvalidFilter(() => parseJobListingQuery(mockReq({ status: 'pending' })));
    expectInvalidFilter(() => parseGenericJobListingQuery(mockReq({ status: 'pending' })));
    expectInvalidFilter(() => parseGenericJobListingQuery(mockReq({ source_type: 'summary' })));
    expect(parseGenericJobListingQuery(mockReq({ status: ' failed ', source_type: 'session_summary' })))
      .toMatchObject({ status: 'failed', sourceType: 'session_summary' });
  });

  it('rejects repeated or non-string status and source_type filters instead of dropping them', () => {
    expectInvalidFilter(() => parseJobListingQuery(mockReq({ status: ['failed', 'pending'] })));
    expectInvalidFilter(() => parseGenericJobListingQuery(mockReq({ status: ['failed', 'pending'] })));
    expectInvalidFilter(() => parseGenericJobListingQuery(mockReq({ source_type: ['agent_event', 'session_summary'] })));
  });

  it('documents HTTP 400 INVALID_FILTER for job listing filters in docs/server-api.md', () => {
    const doc = readFileSync(resolve(import.meta.dir, '../../../docs/server-api.md'), 'utf8');
    const jobsSection = doc.slice(doc.indexOf('#### 5.6.1 GET /v1/jobs'), doc.indexOf('#### 5.6.2 GET /v1/jobs/:id'));
    expect(jobsSection).not.toContain('Other values are ignored');
    expect(jobsSection).toContain('`code: "INVALID_FILTER"`');

    const teamJobsSection = doc.slice(doc.indexOf('#### 5.6.5 GET /v1/teams/:teamId/jobs'), doc.indexOf('#### 5.6.6 GET /v1/projects/:projectId/jobs'));
    expect(teamJobsSection).toContain('`code: "INVALID_FILTER"`');

    const projectJobsSection = doc.slice(doc.indexOf('#### 5.6.6 GET /v1/projects/:projectId/jobs'), doc.indexOf('### 5.7 Members, invites and keys'));
    expect(projectJobsSection).toContain('`code: "INVALID_FILTER"`');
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

function expectInvalidFilter(parse: () => unknown): void {
  let thrown: unknown;
  try {
    parse();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(AppError);
  expect((thrown as AppError).statusCode).toBe(400);
  expect((thrown as AppError).code).toBe('INVALID_FILTER');
}
