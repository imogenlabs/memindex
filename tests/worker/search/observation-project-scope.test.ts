import { describe, expect, it, mock } from 'bun:test';
import { SearchManager } from '../../../src/services/worker/SearchManager.js';

describe('SearchManager.searchObservations scopes through project read keys', () => {
  it('passes merged project read keys to sessionSearch.searchObservations on the SQLite fallback path', async () => {
    const searchObservations = mock(() => []);
    const sessionStore = {
      getProjectReadKeys: (projects: string[]) =>
        projects.includes('work') ? ['work', 'repo', 'repo/feature'] : projects,
    };
    const manager = new SearchManager(
      { searchObservations, searchSessions: mock(() => []), searchUserPrompts: mock(() => []) } as any,
      sessionStore as any,
      null,
    );

    await manager.searchObservations({ query: 'auth', project: 'work', limit: 10 });

    expect(searchObservations).toHaveBeenCalledTimes(1);
    const [, passedOptions] = searchObservations.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(passedOptions.projects).toEqual(['work', 'repo', 'repo/feature']);
  });
});
