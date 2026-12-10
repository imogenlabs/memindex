import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as doctor from '../../src/npx-cli/commands/doctor.js';
import { removeTree } from '../../src/shared/safe-remove.js';

let dataDir: string;
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'doctor-snapshots-')); });
afterEach(() => { removeTree(dataDir, tmpdir()); });
const check = () => doctor.snapshotCheck(dataDir);

describe('doctor snapshot warning', () => {
  it('shows the persisted low-space skip with when it happened and how to recover', () => {
    const skippedAt = '2026-01-01T12:00:00.000Z';
    const reason = 'Snapshot skipped: not enough free disk space; need one snapshot plus 1 GB.';
    writeFileSync(join(dataDir, 'snapshot-skip.json'), JSON.stringify({ skippedAt, reason }));
    expect(check()).toMatchObject({ name: 'Memory snapshots', status: 'warn', required: false });
    expect(check().detail).toContain(reason);
    expect(check().detail).toContain(skippedAt);
    expect(check().detail).toMatch(/free.*space/i);
  });

  it('is read-only and reports no skips in a fresh data folder', () => {
    expect(check()).toMatchObject({ status: 'ok', required: false });
    expect(readdirSync(dataDir)).toEqual([]);
    expect(existsSync(join(dataDir, 'settings.json'))).toBe(false);
  });

  it('reports unreadable skip status as unknown rather than claiming snapshots are healthy', () => {
    writeFileSync(join(dataDir, 'snapshot-skip.json'), '{');
    expect(check()).toMatchObject({ status: 'warn', required: false });
    expect(check().detail).toMatch(/could not read/i);
  });
});

it('prints the low-space reason in the doctor command', async () => {
  const { createCliFixture } = await import('./data-cli-fixture.js');
  const fixture = createCliFixture();
  try {
    const reason = 'Snapshot skipped: not enough free disk space; need one snapshot plus 1 GB. Free some space.';
    writeFileSync(join(fixture.data, 'snapshot-skip.json'), JSON.stringify({ skippedAt: '2026-01-01T12:00:00.000Z', reason }));
    const result = await fixture.run(['doctor']);
    expect(result.stdout).toContain('Memory snapshots');
    expect(result.stdout).toContain(reason);
  } finally { fixture.dispose(); }
}, 30000);
