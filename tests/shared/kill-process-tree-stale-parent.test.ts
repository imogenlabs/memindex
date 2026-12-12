import { describe, it, expect } from 'bun:test';
import { descendantsFromRows, type ProcessTableRow } from '../../src/shared/kill-process-tree.js';

const row = (pid: number, ppid: number, startToken: string | null): ProcessTableRow => ({ pid, ppid, startToken });

describe('descendantsFromRows', () => {
  const rows = [
    row(100, 1, '20261212221400.000000'),
    row(200, 100, '20261212221400.100000'),
    row(300, 200, '20261212221400.200000'),
    // Started a minute earlier by a parent that has since exited; PID 200 was then reused.
    row(400, 200, '20261212221248.000000'),
  ];

  it('drops a child that is older than the process now holding its parent PID (Windows)', () => {
    expect(descendantsFromRows(rows, 100, true).map(d => d.pid)).toEqual([300, 200]);
  });

  it('keeps every parent-PID link when start tokens are not comparable', () => {
    expect(descendantsFromRows(rows, 100, false).map(d => d.pid).sort()).toEqual([200, 300, 400]);
  });

  it('keeps a child whose start token is unknown', () => {
    const unknown = [row(100, 1, '20261212221400.000000'), row(200, 100, null)];
    expect(descendantsFromRows(unknown, 100, true).map(d => d.pid)).toEqual([200]);
  });
});
