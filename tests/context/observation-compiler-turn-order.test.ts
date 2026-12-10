import { describe, expect, it } from 'bun:test';
import { buildTimeline } from '../../src/services/context/ObservationCompiler.js';
import type { Observation } from '../../src/services/context/types.js';

function makeObs(id: number | string, epoch: number): Observation {
  return {
    id,
    type: 'discovery',
    title: `Obs ${id}`,
    subtitle: null,
    narrative: null,
    facts: null,
    concepts: null,
    files_read: null,
    files_modified: null,
    discovery_tokens: 0,
    created_at: new Date(epoch).toISOString(),
    created_at_epoch: epoch,
  };
}

describe('buildTimeline turn observation ordering', () => {
  it('orders same-epoch numeric observations by ascending id regardless of arrival order', () => {
    const turn1 = 1_700_000_000_000;
    const turn2 = 1_700_000_060_000;
    const observations = [
      makeObs(6, turn2),
      makeObs(4, turn2),
      makeObs(5, turn2),
      makeObs(3, turn1),
      makeObs(2, turn1),
      makeObs(1, turn1),
    ];

    const timeline = buildTimeline(observations, []);
    const ids = timeline.map(item => (item.type === 'observation' ? item.data.id : null));
    expect(ids).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('reverses same-epoch string UUID observations from newest-first arrival order', () => {
    const epoch = 1_700_000_000_000;
    const observations = [
      makeObs('uuid-c', epoch),
      makeObs('uuid-b', epoch),
      makeObs('uuid-a', epoch),
    ];

    const timeline = buildTimeline(observations, []);
    const ids = timeline.map(item => (item.type === 'observation' ? item.data.id : null));
    expect(ids).toEqual(['uuid-a', 'uuid-b', 'uuid-c']);
  });
});
