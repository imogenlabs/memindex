import { describe, expect, it, mock } from 'bun:test';
import { SearchOrchestrator } from '../../../src/services/worker/search/SearchOrchestrator.js';

function makeObs(id: number, epoch: number) {
  return {
    id,
    memory_session_id: 's1',
    project: 'proj',
    type: 'discovery',
    title: `Obs ${id}`,
    subtitle: null,
    narrative: null,
    facts: null,
    concepts: null,
    files_read: null,
    files_modified: null,
    prompt_number: 1,
    discovery_tokens: 10,
    created_at: new Date(epoch).toISOString(),
    created_at_epoch: epoch,
  };
}

describe('SearchOrchestrator supplemented partial page default ordering', () => {
  it('sorts supplemented partial pages by date_desc when orderBy is omitted', async () => {
    const now = Date.now();
    const olderSemantic = makeObs(1, now - 60_000);
    const newerSqlite = makeObs(2, now - 10_000);

    const sessionSearch = {
      searchObservations: mock(() => [newerSqlite]),
      searchSessions: mock(() => []),
      searchUserPrompts: mock(() => []),
    };
    const sessionStore = {
      getProjectReadKeys: (p: string[]) => p,
      getObservationsByIds: mock(() => [olderSemantic]),
      getSessionSummariesByIds: mock(() => []),
      getUserPromptsByIds: mock(() => []),
    };
    const orchestrator = new SearchOrchestrator(sessionSearch as any, sessionStore as any, null);
    const result = await orchestrator.supplementEmptyCategories(
      { query: 'auth', searchType: 'observations', limit: 5 },
      {
        results: { observations: [olderSemantic], sessions: [], prompts: [] },
        usedChroma: true,
        strategy: 'chroma',
        semanticBudgetReached: true,
      },
    );

    expect(result.results.observations.map(o => o.id)).toEqual([2, 1]);
  });
});
