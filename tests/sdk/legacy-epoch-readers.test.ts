import { expect, test } from 'bun:test';
import { buildObservationPrompt } from '../../src/sdk/prompts.js';
import { blendedScore } from '../../src/services/reinforcement/rank.js';
import { CorpusRenderer } from '../../src/services/worker/knowledge/CorpusRenderer.js';

test('legacy seconds use their actual instant in observer prompts', () => {
  expect(buildObservationPrompt({ id: 1, tool_name: 'Read', tool_input: '{}', tool_output: '{}', created_at_epoch: 1767225600 }))
    .toContain('<occurred_at>2026-01-01T00:00:00.000Z</occurred_at>');
});
test('reinforcement scores a seconds row like the same millisecond instant', () => {
  const today = new Date('2026-01-03T00:00:00Z');
  const dates = '["2026-01-01","2026-01-02"]';
  expect(blendedScore({ created_at_epoch: 1767225600, reinforcement_dates: dates }, today, 0.5))
    .toBe(blendedScore({ created_at_epoch: 1767225600000, reinforcement_dates: dates }, today, 0.5));
});
test('knowledge evidence dates do not send legacy records back to 1970', () => {
  const text = new CorpusRenderer().renderObservation({ id: 1, project: 'project', type: 'discovery', title: 'Legacy evidence',
    created_at_epoch: 1767225600, facts: [], concepts: [], files_read: [], files_modified: [] } as any);
  expect(text).toContain('*2026-01-01*');
});
