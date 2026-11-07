import { describe, expect, it } from 'bun:test';
import { compareReleaseVersions, workerVersionChange } from '../../src/shared/version-order.js';

describe('compareReleaseVersions', () => {
  it('compares each part as a number', () => {
    expect(compareReleaseVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareReleaseVersions('1.3.0', '1.4.0')).toBeLessThan(0);
    expect(compareReleaseVersions('2.0.0', '13.0.0')).toBeLessThan(0);
    expect(compareReleaseVersions('1.4.0', '1.4.0')).toBe(0);
  });

  it('ranks a pre-release below its own release and above the release before it', () => {
    expect(compareReleaseVersions('1.4.0-beta.1', '1.4.0')).toBeLessThan(0);
    expect(compareReleaseVersions('1.4.0', '1.4.0-beta.1')).toBeGreaterThan(0);
    expect(compareReleaseVersions('1.4.0-beta.1', '1.3.9')).toBeGreaterThan(0);
  });

  it('orders pre-releases the way semver does', () => {
    expect(compareReleaseVersions('1.4.0-beta.10', '1.4.0-beta.9')).toBeGreaterThan(0);
    expect(compareReleaseVersions('1.4.0-alpha', '1.4.0-beta')).toBeLessThan(0);
    expect(compareReleaseVersions('1.4.0-alpha', '1.4.0-alpha.1')).toBeLessThan(0);
    expect(compareReleaseVersions('1.4.0-1', '1.4.0-alpha')).toBeLessThan(0);
    expect(compareReleaseVersions('1.4.0-rc.1', '1.4.0-rc.1')).toBe(0);
    expect(compareReleaseVersions('1.4.0-0', '1.4.0-1')).toBeLessThan(0);
    expect(compareReleaseVersions('1.4.0-0a', '1.4.0-1')).toBeGreaterThan(0);
  });

  it('ignores build metadata and a leading v', () => {
    expect(compareReleaseVersions('1.4.0+abc', '1.4.0')).toBe(0);
    expect(compareReleaseVersions('v1.4.0', '1.4.0')).toBe(0);
  });

  it('gives no answer for a version it cannot read', () => {
    for (const garbage of ['', 'unknown', 'dev', '1.4', '1.4.0.1', '1.x.0', '01.4.0', '1.4.0-', '1.4.0-beta..1', '1.4.0-01', '1.4.0-beta.007', 'latest']) {
      expect({ garbage, result: compareReleaseVersions(garbage, '1.4.0') }).toEqual({ garbage, result: null });
      expect({ garbage, result: compareReleaseVersions('1.4.0', garbage) }).toEqual({ garbage, result: null });
    }
  });
});

describe('workerVersionChange', () => {
  it('upgrades only when the plugin is strictly newer than the running worker', () => {
    expect(workerVersionChange('1.4.0', '1.3.0')).toBe('upgrade');
    expect(workerVersionChange('1.4.0', '1.4.0-beta.2')).toBe('upgrade');
    expect(workerVersionChange('1.4.1-rc.1', '1.4.0')).toBe('upgrade');
  });

  it('keeps a newer worker when the plugin is older', () => {
    expect(workerVersionChange('1.3.0', '1.4.0')).toBe('plugin-older');
    expect(workerVersionChange('1.4.0-beta.2', '1.4.0')).toBe('plugin-older');
    expect(workerVersionChange('1.4.0-beta.9', '1.4.0-beta.10')).toBe('plugin-older');
  });

  it('changes nothing for the same version', () => {
    expect(workerVersionChange('1.4.0', '1.4.0')).toBe('same');
    expect(workerVersionChange('1.4.0+build.7', '1.4.0')).toBe('same');
  });

  it('never replaces the worker when either version cannot be read', () => {
    expect(workerVersionChange('not-a-version', '1.4.0')).toBe('unreadable');
    expect(workerVersionChange('1.4.0', 'dev')).toBe('unreadable');
    expect(workerVersionChange('unknown', '1.4.0')).toBe('unreadable');
    expect(workerVersionChange('1.5.0-01', '1.4.0')).toBe('unreadable');
  });
});
