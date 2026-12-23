import { describe, expect, test } from 'bun:test';
import { isSyncStatus, presentSync, type SyncStatusForDisplay } from '../../../src/ui/viewer/utils/sync-presentation.ts';

export const current = (): SyncStatusForDisplay => ({
  configured: true, state: 'current', mode: 'polling', observedAt: 100_000, checkedAt: 99_000,
  message: 'Shared records are current with the last confirmed cloud check.', download: { lastSuccessAt: 99_000 },
  projection: { remaining: '0' },
  completeness: { pushQuarantine: 0, pullQuarantine: 0, excludedNative: 0, scope: 'eligible' },
});

describe('sync evidence presentation', () => {
  test('a connected feed without sync evidence never means cloud current', () => {
    expect(presentSync(null, null, 1).state).toBe('unknown');
    expect(presentSync(null, null, 1).isCurrent).toBe(false);
  });
  test('uses decimal strings without rounding and names the actual mode', () => {
    const status = current();
    status.state = 'catching-up';
    status.projection.remaining = '18446744073709551615';
    const shown = presentSync(status, 5000, 6000);
    expect(shown.detail).toContain('18446744073709551615');
    expect(shown.detail).toContain('HTTP polling');
    expect(shown.isCurrent).toBe(false);
  });
  test('expires old evidence using monotonic receipt time despite different server clocks', () => {
    const status = current();
    expect(presentSync(status, 1000, 1000).state).toBe('current');
    expect(presentSync(status, 1000, 60_000).state).toBe('current');
    expect(presentSync(status, 1000, 60_001).state).toBe('stale');
    status.observedAt += 500_000_000;
    status.checkedAt! += 500_000_000;
    status.download!.lastSuccessAt! += 500_000_000;
    expect(presentSync(status, 1000, 60_001).state).toBe('stale');
  });
  test('keeps failures distinct from limited historical scope', () => {
    const status = current();
    status.state = 'partial';
    status.completeness.scope = 'local-history-excluded';
    status.completeness.excludedNative = 50;
    expect(presentSync(status, 0, 0).label).toBe('Limited sync scope');
    status.completeness.pullQuarantine = 1;
    expect(presentSync(status, 0, 0).label).toBe('Cloud sync incomplete');
    status.state = 'offline';
    expect(presentSync(status, 0, 100_000).state).toBe('offline');
  });
  test('fresh matching hub evidence can confirm quiet realtime after an older completed pull', () => {
    const status = current();
    status.mode = 'realtime';
    status.download!.lastSuccessAt = 1;
    const shown = presentSync(status, 0, 10);
    expect(shown.state).toBe('current');
    expect(shown.detail).toContain('realtime');
    status.download!.lastSuccessAt = null;
    expect(presentSync(status, 0, 10).state).toBe('unknown');
  });
  test('rejects malformed metadata and impossible clock evidence', () => {
    expect(isSyncStatus(current())).toBe(true);
    expect(isSyncStatus({ ...current(), state: 'green' })).toBe(false);
    expect(isSyncStatus({ ...current(), observedAt: Infinity })).toBe(false);
    const status = current();
    status.checkedAt = status.observedAt + 1;
    status.download!.lastSuccessAt = status.observedAt + 1;
    expect(presentSync(status, 0, 0).state).toBe('unknown');
  });
  test('shows authoritative hosted publication lag without inventing a device download', () => {
    const sync: SyncStatusForDisplay = {
      configured: true, state: 'catching-up', mode: 'polling',
      observedAt: 100_000, checkedAt: 99_000, message: 'Updating with your synced work.',
      download: null,
      projection: { epoch: '9', headSeq: '1234', projectedSeq: '1000', remaining: '234' },
      completeness: { pushQuarantine: 0, pullQuarantine: 0, excludedNative: null, scope: 'unknown' },
    };
    const shown = presentSync(sync, 99_000, 100_000, 'cloud');
    expect(shown.state).toBe('catching-up');
    expect(shown.detail).toContain('Changes remaining: 234.');
    expect(presentSync(sync, 99_000, 100_000, 'local').state).toBe('unknown');
    expect(presentSync(sync, 99_000, 160_001, 'cloud').state).toBe('stale');
    expect(presentSync({ ...sync, projection: { ...sync.projection, projectedSeq: null, remaining: '1234' } }, 99_000, 100_000, 'cloud').state).toBe('catching-up');
    expect(presentSync({ ...sync, projection: { ...sync.projection, remaining: '999' } }, 99_000, 100_000, 'cloud').state).toBe('unknown');
    expect(presentSync({ ...sync, projection: { ...sync.projection, headSeq: 'invalid' } }, 99_000, 100_000, 'cloud').state).toBe('unknown');
    expect(presentSync({ ...sync, projection: { ...sync.projection, epoch: '' } }, 99_000, 100_000, 'cloud').state).toBe('unknown');
    expect(presentSync({ ...sync, state: 'current' }, 99_000, 100_000, 'cloud').state).toBe('unknown');
    for (const state of ['current', 'partial'] as const) {
      const caughtUp: SyncStatusForDisplay = { ...sync, state, projection: { ...sync.projection, projectedSeq: '1234', remaining: '0' } };
      expect(presentSync(caughtUp, 99_000, 100_000, 'cloud').state).toBe(state);
      expect(presentSync({ ...caughtUp, projection: { ...caughtUp.projection, projectedSeq: null } }, 99_000, 100_000, 'cloud').state).toBe('unknown');
    }
  });
  test('keeps fresh hosted same-head publication repair distinct from unknown or current', () => {
    const status: SyncStatusForDisplay = {
      ...current(), state: 'catching-up', mode: 'realtime', download: null,
      message: 'Updating Work View review data.',
      projection: { epoch: '1', headSeq: '17', projectedSeq: '17', remaining: '0' },
    };
    const shown = presentSync(status, 1000, 1000, 'cloud');
    expect(shown.state).toBe('catching-up');
    expect(shown.detail).toContain(status.message);
    expect(shown.isCurrent).toBe(false);
    expect(shown.detail).not.toContain('Changes remaining:');
    expect(presentSync(status, 1000, 60_001, 'cloud').state).toBe('stale');
    expect(presentSync({ ...status, projection: { ...status.projection, remaining: '1' } }, 1000, 1000, 'cloud').state).toBe('unknown');
    expect(presentSync({ ...status, projection: { ...status.projection, headSeq: '0', projectedSeq: '0' } }, 1000, 1000, 'cloud').state).toBe('unknown');
    expect(presentSync({ ...status, projection: { ...status.projection, headSeq: '18', remaining: '1' } }, 1000, 1000, 'cloud').detail).toContain('Changes remaining: 1.');
  });
});
