import { expect, test } from 'bun:test';
import { renderProgressiveSearchResult } from '../../src/shared/progressive-search.js';

for (const [epoch, expected] of [[1767225600123, '2026-01-01T00:00:00Z'], [1767225600, '2026-01-01T00:00:00Z'], [null, 'unknown']] as const) {
  test(`shallow and selected recall retain original creation time ${epoch}`, () => {
    const row = { id: '1', title: 'Original finding', kind: 'observation', project: 'project', createdAt: epoch, type: 'discovery' };
    const base = { mode: 'guided', label: 'Memory', project: 'project', reason: null, trace: [], observations: [], index: [] };
    expect(renderProgressiveSearchResult({ ...base, step: 1, index: [row] } as any)).toContain(`Created: ${expected}`);
    expect(renderProgressiveSearchResult({ ...base, step: 3, observations: [{ ...row, content: 'Original evidence', truncated: false }] } as any)).toContain(`Created: ${expected}`);
  });
}
