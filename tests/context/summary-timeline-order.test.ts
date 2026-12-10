import { expect, test } from 'bun:test';
import { buildTimeline } from '../../src/services/context/ObservationCompiler.js';
import type { SummaryTimelineItem } from '../../src/services/context/types.js';

test('summaries sharing a display time keep oldest stored order and end on the newest', () => {
  const summary = (id: number): SummaryTimelineItem => ({
    id, memory_session_id: `session-${id}`, request: `Request ${id}`,
    investigated: null, learned: null, completed: null, next_steps: null,
    created_at: '2026-01-01T00:00:00Z', created_at_epoch: 1767225600000,
    displayEpoch: 1767225600000, displayTime: '2026-01-01T00:00:00Z', shouldShowLink: false,
  });
  const input = [summary(2), summary(1)];
  expect(buildTimeline([], input).map(item => item.data.id)).toEqual([1, 2]);
  expect(input.map(item => item.id)).toEqual([2, 1]);
});
