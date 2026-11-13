import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

function probe(scenario: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viewer-status-')));
  try {
    const home = join(dir, 'home');
    const data = join(dir, 'data');
    mkdirSync(home);
    mkdirSync(data);
    const child = spawnSync(process.execPath, [join(import.meta.dir, 'fixtures/sse-processing-status.ts')], {
      cwd: join(import.meta.dir, '../../..'),
      env: { ...process.env, HOME: home, TMPDIR: dir, MEMINDEX_DATA_DIR: data,
        MEMINDEX_WORKER_PORT: '39791', VIEWER_STATUS_SCENARIO: scenario },
      timeout: 15_000,
      encoding: 'utf8',
    });
    if (child.error) throw child.error;
    expect(child.status, child.stderr).toBe(0);
    return JSON.parse(child.stdout.trim().split('\n').at(-1)!);
  } finally {
    removeTree(dir, realpathSync(tmpdir()));
  }
}

describe('viewer processing status after a stream gap', () => {
  it('loads mounted status and reconciles a silent gap through authenticated worker reads', () => {
    const result = probe('recover');
    expect(result.initial).toEqual({ isProcessing: true, queueDepth: 7 });
    expect(result.recovered).toEqual({ isProcessing: false, queueDepth: 0 });
    expect(result.authenticated).toBe(true);
    expect(result.requests).toBe(2);
  });

  it('refreshes on stream open and error without overwriting a newer stream status', () => {
    const result = probe('events');
    expect(result.opened).toEqual({ isProcessing: true, queueDepth: 2 });
    expect(result.afterOlderHttp).toEqual({ isProcessing: true, queueDepth: 5 });
    expect(result.requests).toBe(3);
  });

  it('skips hidden refreshes and reconciles when visibility or focus returns', () => {
    const result = probe('visibility');
    expect(result.hiddenRequests).toBe(1);
    expect(result.visible).toEqual({ isProcessing: true, queueDepth: 3 });
    expect(result.focused).toEqual({ isProcessing: false, queueDepth: 0 });
    expect(result.requests).toBe(3);
  });

  it('aborts a hung request in ten seconds and clears requests, listeners and timers on unmount', () => {
    const result = probe('cleanup');
    expect(result.beforeDeadline).toBe(false);
    expect(result.atDeadline).toBe(true);
    expect(result.requestsAtNextTick).toBe(2);
    expect(result.abortedOnUnmount).toBe(true);
    expect(result.requestsAfterUnmount).toBe(2);
    expect(result.remainingTimers).toBe(0);
    expect(result.remainingListeners).toBe(0);
    expect(result.updatesAfterUnmount).toBe(0);
    expect(result.closedStreams).toBe(1);
  });
});
