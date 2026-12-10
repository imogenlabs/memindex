import { describe, expect, it, mock } from 'bun:test';
import { SearchManager } from '../../src/services/worker/SearchManager.js';

function makeObs(id: number, file: string, title: string, iso: string) {
  return {
    id,
    memory_session_id: 's1',
    project: 'proj',
    type: 'discovery',
    title,
    subtitle: null,
    narrative: null,
    facts: null,
    concepts: null,
    files_read: null,
    files_modified: JSON.stringify([file]),
    prompt_number: 1,
    discovery_tokens: 10,
    created_at: iso,
    created_at_epoch: Date.parse(iso),
  };
}

describe('SearchManager preserves chronological order across revisited files', () => {
  it('only merges adjacent file rows when orderBy is date_asc', async () => {
    const obs = [
      makeObs(1, 'src/a.ts', 'First on A', '2026-01-01T10:00:00.000Z'),
      makeObs(2, 'src/b.ts', 'Middle on B', '2026-01-01T11:00:00.000Z'),
      makeObs(3, 'src/a.ts', 'Third on A', '2026-01-01T12:00:00.000Z'),
    ];
    const manager = new SearchManager(
      {
        searchObservations: mock(() => obs),
        searchSessions: mock(() => []),
        searchUserPrompts: mock(() => []),
      } as any,
      { getProjectReadKeys: (p: string[]) => p } as any,
      null,
      {
        formatSearchTableHeader: () => '| ID | Title |',
        formatObservationSearchRow: (o: any) => ({ row: `| #${o.id} | ${o.title} |`, time: o.created_at }),
        formatSessionSearchRow: () => ({ row: '', time: '' }),
        formatUserPromptSearchRow: () => ({ row: '', time: '' }),
      } as any,
      {} as any,
    );

    const res = await manager.search({ query: 'order', orderBy: 'date_asc', type: 'observations' });
    const text = res.content[0].text;
    const i1 = text.indexOf('First on A');
    const i2 = text.indexOf('Middle on B');
    const i3 = text.indexOf('Third on A');
    expect(i1).toBeGreaterThan(-1);
    expect(i2).toBeGreaterThan(i1);
    expect(i3).toBeGreaterThan(i2);
  });
});
