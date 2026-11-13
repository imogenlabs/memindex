import { describe, expect, it } from 'bun:test';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { parseRetentionDays } from '../../src/shared/retention-days.js';

describe('MEMINDEX_LOG_RETENTION_DAYS', () => {
  it('keeps daily logs for 30 days by default', () => {
    expect(parseRetentionDays(SettingsDefaultsManager.getAllDefaults().MEMINDEX_LOG_RETENTION_DAYS)).toBe(30);
  });

  it('keeps every log when the value is zero, blank or not a whole number', () => {
    for (const value of ['0', '', ' ', '-5', '7.5', 'forever']) expect(parseRetentionDays(value)).toBe(0);
    expect(parseRetentionDays(' 14 ')).toBe(14);
  });
});
