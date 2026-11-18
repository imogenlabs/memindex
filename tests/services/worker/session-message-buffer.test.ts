import { describe, test, expect } from 'bun:test';
import { SessionMessageBuffer } from '../../../src/services/worker/SessionMessageBuffer.js';
import type { PendingMessage, PendingMessageWithId } from '../../../src/services/worker-types.js';

function obs(toolName: string, toolUseId?: string): PendingMessage {
  return { type: 'observation', tool_name: toolName, tool_input: {}, tool_response: {}, toolUseId };
}

async function drainAll(buffer: SessionMessageBuffer, sessionDbId: number): Promise<PendingMessageWithId[]> {
  const controller = new AbortController();
  const collected: PendingMessageWithId[] = [];
  for await (const msg of buffer.drain({
    sessionDbId,
    signal: controller.signal,
    idleTimeoutMs: 30,
    onIdleTimeout: () => controller.abort(),
  })) {
    collected.push(msg);
  }
  return collected;
}

describe('SessionMessageBuffer (in-RAM observation buffer)', () => {
  test('releases an idle generator while another session waits for its slot', async () => {
    const buffer = new SessionMessageBuffer();
    const controller = new AbortController();
    let idleReleased = false;
    const drain = buffer.drain({
      sessionDbId: 1, signal: controller.signal, idleTimeoutMs: 60_000,
      shouldReleaseIdleSlot: () => true,
      onIdleTimeout: () => { idleReleased = true; },
    });
    const next = drain.next();
    const deadline = setTimeout(() => controller.abort(), 1_500);
    try {
      expect((await next).done).toBe(true);
      expect(idleReleased).toBe(true);
    } finally {
      clearTimeout(deadline);
      controller.abort();
      await drain.return(undefined);
    }
  });

  test('discarding buffered work wakes summary waiters while keeping deduplication', async () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'discarded-id'));
    const summary = buffer.enqueue(1, { type: 'summarize' });
    const stored = buffer.waitForSummaries(1, 100, summary);
    expect(buffer.discardKeepingDedup(1)).toBe(2);
    expect(await stored).toBe(false);
    expect(buffer.getTotalDepth()).toBe(0);
    expect(buffer.enqueue(1, obs('Read', 'discarded-id'))).toBe(0);
    expect(buffer.enqueue(1, obs('Read', 'new-id'))).toBeGreaterThan(0);
  });

  test('enqueue assigns increasing ids and reports depth', () => {
    const buffer = new SessionMessageBuffer();
    const id1 = buffer.enqueue(1, obs('Read'));
    const id2 = buffer.enqueue(1, obs('Write'));
    expect(id2).toBeGreaterThan(id1);
    expect(buffer.getPendingCount(1)).toBe(2);
    expect(buffer.getTotalDepth()).toBe(2);
  });

  test('dedups observations by toolUseId within a session, but never dedups summarize/no-id', () => {
    const buffer = new SessionMessageBuffer();
    expect(buffer.enqueue(1, obs('Read', 'tool-abc'))).toBeGreaterThan(0);
    expect(buffer.enqueue(1, obs('Read', 'tool-abc'))).toBe(0);
    expect(buffer.enqueue(1, obs('Read'))).toBeGreaterThan(0);
    expect(buffer.enqueue(1, obs('Read'))).toBeGreaterThan(0);
    expect(buffer.enqueue(2, obs('Read', 'tool-abc'))).toBeGreaterThan(0);
  });

  test('drain yields buffered messages in FIFO order with id + timestamp', async () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, obs('Write', 'b'));
    const drained = await drainAll(buffer, 1);
    expect(drained.map(m => m.tool_name)).toEqual(['Read', 'Write']);
    expect(drained[0]._persistentId).toBeGreaterThan(0);
    expect(typeof drained[0]._originalTimestamp).toBe('number');
  });

  test('confirm removes a message; resetClaimed makes claimed messages re-drainable', async () => {
    const buffer = new SessionMessageBuffer();
    const id = buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, obs('Write', 'b'));

    const first = await drainAll(buffer, 1);
    expect(first.length).toBe(2);
    expect(buffer.getPendingCount(1)).toBe(2);

    expect(buffer.confirm(id)).toBe(1);
    expect(buffer.getPendingCount(1)).toBe(1);

    expect(buffer.resetClaimed(1)).toBe(1);
    const second = await drainAll(buffer, 1);
    expect(second.map(m => m.tool_name)).toEqual(['Write']);
  });

  test('clear empties a session; dispose forgets it', () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, obs('Write', 'b'));
    expect(buffer.clear(1)).toBe(2);
    expect(buffer.getPendingCount(1)).toBe(0);
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.dispose(1);
    expect(buffer.enqueue(1, obs('Read', 'a'))).toBeGreaterThan(0);
  });

  test('clear also resets the dedup set so a previously-seen toolUseId re-enters', () => {
    const buffer = new SessionMessageBuffer();
    expect(buffer.enqueue(1, obs('Read', 'a'))).toBeGreaterThan(0);
    expect(buffer.clear(1)).toBe(1);
    expect(buffer.enqueue(1, obs('Read', 'a'))).toBeGreaterThan(0);
  });

  test('drain ends via idle timeout when no work arrives', async () => {
    const buffer = new SessionMessageBuffer();
    const controller = new AbortController();
    let idleFired = false;
    const start = Date.now();
    const iterated: PendingMessageWithId[] = [];
    for await (const msg of buffer.drain({
      sessionDbId: 99,
      signal: controller.signal,
      idleTimeoutMs: 25,
      onIdleTimeout: () => { idleFired = true; controller.abort(); },
    })) {
      iterated.push(msg);
    }
    expect(idleFired).toBe(true);
    expect(iterated.length).toBe(0);
    expect(Date.now() - start).toBeGreaterThanOrEqual(20);
  });

  test('peekTypes reflects buffered message types', () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, obs('Read', 'a'));
    buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'done' });
    const types = buffer.peekTypes(1);
    expect(types).toEqual([
      { message_type: 'observation', tool_name: 'Read' },
      { message_type: 'summarize', tool_name: null },
    ]);
  });

  test('summary wait completes immediately when no summaries are buffered', async () => {
    const buffer = new SessionMessageBuffer();
    expect(await buffer.waitForSummaries(1, 1000)).toBe(true);
    buffer.enqueue(1, obs('Read'));
    expect(await buffer.waitForSummaries(1, 1000)).toBe(true);
  });

  test('summary wait requires confirmation of every snapshotted summary only', async () => {
    const buffer = new SessionMessageBuffer();
    const first = buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'first' });
    const second = buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'second' });
    const observation = buffer.enqueue(1, obs('Read'));
    const otherSession = buffer.enqueue(2, { type: 'summarize', last_assistant_message: 'other' });
    let settled = false;
    const completed = buffer.waitForSummaries(1, 1000).then(result => { settled = true; return result; });
    const later = buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'later' });
    buffer.confirm(first, 'stored');
    buffer.confirm(observation);
    buffer.confirm(otherSession);
    await Promise.resolve();
    expect(settled).toBe(false);
    buffer.confirm(second, 'stored');
    expect(await completed).toBe(true);
    expect(buffer.getMessagesByIds(1, [later])).toHaveLength(1);
  });

  test('claimed summaries still wait until storage confirms them', async () => {
    const buffer = new SessionMessageBuffer();
    const id = buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'claimed' });
    expect(buffer.claimNextMatching(1, () => true)?._persistentId).toBe(id);
    const completed = buffer.waitForSummaries(1, 1000);
    buffer.confirm(id, 'stored');
    expect(await completed).toBe(true);
  });

  for (const action of ['clear', 'dispose'] as const) {
    test(`${action} fails a summary wait instead of reporting storage success`, async () => {
      const buffer = new SessionMessageBuffer();
      buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'discarded' });
      const completed = buffer.waitForSummaries(1, 1000);
      buffer[action](1);
      expect(await Promise.race([completed, Promise.resolve('pending')])).toBe(false);
    });
  }

  test('parking a watched summary fails the wait', async () => {
    const buffer = new SessionMessageBuffer();
    const id = buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'parked' });
    const completed = buffer.waitForSummaries(1, 1000);
    buffer.park(1, [id], 'attempt-1');
    expect(await Promise.race([completed, Promise.resolve('pending')])).toBe(false);
    expect(await Promise.race([buffer.waitForSummaries(1, 1000), Promise.resolve('pending')])).toBe(false);
  });

  test('parking other work does not fail a summary wait', async () => {
    const buffer = new SessionMessageBuffer();
    const id = buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'stored' });
    const observation = buffer.enqueue(1, obs('Read'));
    const completed = buffer.waitForSummaries(1, 1000);
    const later = buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'later' });
    buffer.park(1, [observation, later], 'attempt-2');
    buffer.confirm(id, 'stored');
    expect(await completed).toBe(true);
  });

  test('summary wait times out if storage never confirms it', async () => {
    const buffer = new SessionMessageBuffer();
    buffer.enqueue(1, { type: 'summarize', last_assistant_message: 'not stored' });
    expect(await buffer.waitForSummaries(1, 5)).toBe(false);
  });

  test('a targeted wait never treats a missing capture as already stored', async () => {
    const buffer = new SessionMessageBuffer();
    expect(await buffer.waitForSummaries(1, 1000, 123)).toBe(false);
  });
});

 test('clearUnclaimed keeps the receipt identities of discarded inputs', () => {
   const buffer = new SessionMessageBuffer();
   const confirmed = buffer.enqueue(1, obs('Read', 'confirmed'));
   buffer.confirm(confirmed);
   const claimed = buffer.enqueue(1, obs('Read', 'claimed'));
   buffer.claimNextMatching(1, () => true);
   buffer.enqueue(1, obs('Write', 'unsent'));
   expect(buffer.clearUnclaimed(1)).toBe(1);
   expect(buffer.getMessagesByIds(1, [claimed])).toHaveLength(1);
   for (const id of ['confirmed', 'claimed', 'unsent']) expect(buffer.enqueue(1, obs('Read', id))).toBe(0);
 });
