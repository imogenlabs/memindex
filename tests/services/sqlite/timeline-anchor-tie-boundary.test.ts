import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';

const PROJECT = 'timeline-tie-boundary-test';
const MEMORY_SESSION_ID = 'mem-session-tie-boundary';
const CONTENT_SESSION_ID = 'content-tie-boundary';

describe('getTimelineAroundTimestamp / getTimelineAroundObservation (epoch anchor)', () => {
  let store: SessionStore;
  let testDbPath: string;

  beforeEach(() => {
    testDbPath = join(tmpdir(), `test-timeline-tie-${crypto.randomUUID()}.db`);
    store = new SessionStore(testDbPath);
    const sdkId = store.createSDKSession(CONTENT_SESSION_ID, PROJECT, 'initial prompt');
    store.updateMemorySessionId(sdkId, MEMORY_SESSION_ID);
  });

  afterEach(() => {
    store.close();
    try {
      require('fs').unlinkSync(testDbPath);
    } catch (e) {
    }
  });

  const baseEpoch = Date.UTC(2024, 0, 1, 0, 0, 0);
  const stepMs = 60_000;

  function seedSpaced(count: number): number[] {
    const ids: number[] = [];
    for (let i = 0; i < count; i++) {
      const result = store.storeObservation(
        MEMORY_SESSION_ID,
        PROJECT,
        {
          type: 'discovery',
          title: `Spaced observation #${i + 1}`,
          subtitle: null,
          facts: [],
          narrative: null,
          concepts: [],
          files_read: [],
          files_modified: [],
        },
        i + 1,
        0,
        baseEpoch + i * stepMs
      );
      ids.push(result.id);
    }
    return ids;
  }

  it('returns exactly depthBefore/depthAfter real neighbors when a single row ties the anchor epoch', () => {
    const before = seedSpaced(3);
    const tieEpoch = baseEpoch + 3 * stepMs;
    const tied = store.storeObservation(
      MEMORY_SESSION_ID,
      PROJECT,
      {
        type: 'discovery',
        title: 'Tied-at-anchor observation',
        subtitle: null,
        facts: [],
        narrative: null,
        concepts: [],
        files_read: [],
        files_modified: [],
      },
      4,
      0,
      tieEpoch
    );
    const afterIds: number[] = [];
    for (let i = 0; i < 3; i++) {
      const result = store.storeObservation(
        MEMORY_SESSION_ID,
        PROJECT,
        {
          type: 'discovery',
          title: `After observation #${i + 1}`,
          subtitle: null,
          facts: [],
          narrative: null,
          concepts: [],
          files_read: [],
          files_modified: [],
        },
        5 + i,
        0,
        tieEpoch + (i + 1) * stepMs
      );
      afterIds.push(result.id);
    }

    const timeline = store.getTimelineAroundTimestamp(tieEpoch, 3, 3, PROJECT);
    const returnedIds = timeline.observations.map((o: any) => o.id).sort((a: number, b: number) => a - b);

    expect(returnedIds).toEqual([...before, tied.id, ...afterIds].sort((a, b) => a - b));
    expect(returnedIds.filter(id => before.includes(id)).length).toBe(3);
    expect(returnedIds.filter(id => afterIds.includes(id)).length).toBe(3);
  });

  it('returns exactly depthBefore/depthAfter real neighbors when several rows tie the anchor epoch', () => {
    const before = seedSpaced(2);
    const tieEpoch = baseEpoch + 2 * stepMs;

    const tiedResult = store.storeObservations(
      MEMORY_SESSION_ID,
      PROJECT,
      [
        { type: 'discovery', title: 'Tied A', subtitle: null, facts: [], narrative: null, concepts: [], files_read: [], files_modified: [] },
        { type: 'discovery', title: 'Tied B', subtitle: null, facts: [], narrative: null, concepts: [], files_read: [], files_modified: [] },
        { type: 'discovery', title: 'Tied C', subtitle: null, facts: [], narrative: null, concepts: [], files_read: [], files_modified: [] },
      ],
      null,
      3,
      0,
      tieEpoch
    );

    const afterIds: number[] = [];
    for (let i = 0; i < 2; i++) {
      const result = store.storeObservation(
        MEMORY_SESSION_ID,
        PROJECT,
        { type: 'discovery', title: `After #${i + 1}`, subtitle: null, facts: [], narrative: null, concepts: [], files_read: [], files_modified: [] },
        4 + i,
        0,
        tieEpoch + (i + 1) * stepMs
      );
      afterIds.push(result.id);
    }

    const timeline = store.getTimelineAroundTimestamp(tieEpoch, 2, 2, PROJECT);
    const returnedIds = timeline.observations.map((o: any) => o.id);

    expect(before.every(id => returnedIds.includes(id))).toBe(true);
    expect(tiedResult.observationIds.every(id => returnedIds.includes(id))).toBe(true);
    expect(afterIds.every(id => returnedIds.includes(id))).toBe(true);
  });

  it('surfaces rows tied at the anchor even when there is nothing strictly before or after', () => {
    const tieEpoch = baseEpoch;
    const tiedResult = store.storeObservations(
      MEMORY_SESSION_ID,
      PROJECT,
      [
        { type: 'discovery', title: 'Only A', subtitle: null, facts: [], narrative: null, concepts: [], files_read: [], files_modified: [] },
        { type: 'discovery', title: 'Only B', subtitle: null, facts: [], narrative: null, concepts: [], files_read: [], files_modified: [] },
      ],
      null,
      1,
      0,
      tieEpoch
    );

    const timeline = store.getTimelineAroundTimestamp(tieEpoch, 3, 3, PROJECT);
    const returnedIds = timeline.observations.map((o: any) => o.id);

    expect(returnedIds.sort()).toEqual([...tiedResult.observationIds].sort());
  });

  it('does not over-count the after side by one when the anchor matches no real row', () => {
    const ids = seedSpaced(6);
    const anchorEpoch = baseEpoch + 2 * stepMs + stepMs / 2;

    const timeline = store.getTimelineAroundTimestamp(anchorEpoch, 2, 2, PROJECT);
    const returnedIds = timeline.observations.map((o: any) => o.id).sort((a: number, b: number) => a - b);

    expect(returnedIds).toEqual([ids[1], ids[2], ids[3], ids[4]]);
  });
});
