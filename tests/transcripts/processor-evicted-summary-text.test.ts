import { expect, test } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { setIngestContext } from '../../src/services/worker/http/shared.js';
import { TranscriptEventProcessor } from '../../src/services/transcripts/processor.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';

test('session eviction preserves the last assistant reply until its summary is accepted', async () => {
  const schema: TranscriptSchema = { name: 'evicted-summary', sessionIdPath: 'session', events: [
    { name: 'context', match: { path: 'type', equals: 'context' }, action: 'session_context' },
    { name: 'assistant', match: { path: 'type', equals: 'assistant' }, action: 'assistant_message', fields: { message: 'text' } },
    { name: 'end', match: { path: 'type', equals: 'end' }, action: 'session_end' },
  ] };
  const watch = { name: 'evicted-summary', path: '/unused', workspace: '/repo', schema };
  const store = new SessionStore(':memory:');
  store.createSDKSession('first', 'repo', 'prompt', undefined, watch.name);
  const queued: string[] = [];
  setIngestContext({
    sessionManager: { queueSummarize: (_id: number, message: string) => queued.push(message) } as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: { broadcastSummarizeQueued() {} } as any,
    ensureGeneratorRunning: async () => {},
  });
  try {
    const processor = new TranscriptEventProcessor('in-process', 1);
    await processor.processEntry({ session: 'first', type: 'assistant', text: 'Completed the work' }, watch, schema);
    await processor.processEntry({ session: 'second', type: 'context' }, watch, schema);
    expect([...(processor as any).sessions.keys()]).toEqual(['evicted-summary:second']);
    await processor.processEntry({ session: 'first', type: 'end' }, watch, schema);
    expect(queued).toEqual(['Completed the work']);
    expect((processor as any).sessions.size).toBe(0);
  } finally { store.close(); }
});
