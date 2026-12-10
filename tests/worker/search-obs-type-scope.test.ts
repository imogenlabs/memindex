import { describe, expect, it, mock } from 'bun:test';
import { SearchManager } from '../../src/services/worker/SearchManager.js';

describe('SearchManager obs_type scopes search to observations', () => {
  it('does not query sessions or prompts when obs_type is set without an explicit type category', async () => {
    const searchObservations = mock(() => []);
    const searchSessions = mock(() => []);
    const searchUserPrompts = mock(() => []);
    const manager = new SearchManager(
      { searchObservations, searchSessions, searchUserPrompts } as any,
      { getProjectReadKeys: (p: string[]) => p } as any,
      null,
    );

    await manager.search({ query: 'auth', obs_type: 'bugfix' });

    expect(searchObservations).toHaveBeenCalledTimes(1);
    expect(searchSessions).not.toHaveBeenCalled();
    expect(searchUserPrompts).not.toHaveBeenCalled();
  });
});
