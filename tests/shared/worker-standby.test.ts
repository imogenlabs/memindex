import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  STANDBY_FAILURE_BACKOFF_MS,
  clearStandbyRecord,
  readStandbyRecord,
  recentStandbyFailure,
  recordStandbyFailure,
  writeStandbyRecord,
} from '../../src/shared/worker-standby.js';

describe('worker standby record and failure backoff (AMEM-78)', () => {
  const originalDataDir = process.env.MEMINDEX_DATA_DIR;
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'memindex-standby-'));
    process.env.MEMINDEX_DATA_DIR = dataDir;
  });

  afterEach(() => {
    if (originalDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
    else process.env.MEMINDEX_DATA_DIR = originalDataDir;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('a standby leaving removes only its own record', () => {
    writeStandbyRecord({ pid: 111, port: 40001, version: '1.2.3', startedAt: '2026-10-17T00:00:00.000Z' });
    clearStandbyRecord(222);
    expect(readStandbyRecord()?.pid).toBe(111);
    clearStandbyRecord(111);
    expect(readStandbyRecord()).toBeNull();
  });

  it('holds back the same bundle for the backoff window, and never a different one', () => {
    const failedAt = new Date('2026-10-17T10:00:00.000Z');
    recordStandbyFailure('bundle-a', 'it did not answer', failedAt);

    expect(recentStandbyFailure('bundle-a', failedAt.getTime() + 60_000)?.reason).toBe('it did not answer');
    expect(recentStandbyFailure('bundle-b', failedAt.getTime() + 60_000)).toBeNull();
    expect(recentStandbyFailure('bundle-a', failedAt.getTime() + STANDBY_FAILURE_BACKOFF_MS)).toBeNull();
    expect(recentStandbyFailure(null, failedAt.getTime())).toBeNull();
  });
});
