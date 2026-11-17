import { describe, expect, it } from 'bun:test';
import { runningMeaningSearchCheck, type WorkerMeaningSearchStatus } from '../../src/npx-cli/commands/doctor-search.js';

const report: WorkerMeaningSearchStatus = {
  pluginRoot: '/installed/plugin', state: 'loaded', modelLoaded: true, libraryAvailable: true,
};

describe('doctor running meaning search', () => {
  it('does not claim an older worker loaded the model based on another folder', () => {
    const row = runningMeaningSearchCheck(null);
    expect(row.status).toBe('warn');
    expect(row.detail).toContain('cannot report whether its model loaded');
    expect(row.detail).toContain('npx memindex restart');
  });

  it('does not mistake idle unloading or first use for a load failure', () => {
    for (const state of ['idle', 'not_started', 'loading'] as const) {
      expect(runningMeaningSearchCheck({ ...report, state, modelLoaded: false }).status).toBe('ok');
    }
  });
});
