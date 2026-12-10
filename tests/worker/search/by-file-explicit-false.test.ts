import { describe, expect, it } from 'bun:test';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';

describe('SearchOrchestrator.normalizeParams isFolder boolean coercion', () => {
  it('converts string "false" to boolean false and "true" to boolean true', () => {
    const orchestrator = new SearchOrchestrator(
      {} as any,
      {} as any,
      {} as any,
    );
    const falseParams = orchestrator.normalizeParams({ isFolder: 'false' } as any);
    const trueParams = orchestrator.normalizeParams({ isFolder: 'true' } as any);
    expect(falseParams.isFolder).toBe(false);
    expect(trueParams.isFolder).toBe(true);
  });
});
