// SPDX-License-Identifier: Apache-2.0
import { expect, test } from 'bun:test';
import { TranscriptEventProcessor, type TranscriptFileContext } from '../../src/services/transcripts/processor.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';

const schema: TranscriptSchema = { name: 'reply-retention', sessionIdPath: 'session', events: [
  { name: 'reply', match: { path: 'type', equals: 'reply' }, action: 'assistant_message', fields: { message: 'text' } },
  { name: 'context', match: { path: 'type', equals: 'context' }, action: 'session_context' },
] };
const watch = { name: 'reply-retention', path: '/unused', schema };

test('bounds retained assistant replies even when a schema never ends sessions', async () => {
  const processor = new TranscriptEventProcessor('in-process', 2);
  for (const session of ['first', 'second', 'third', 'fourth']) {
    await processor.processEntry({ type: 'reply', session, text: session }, watch, schema);
  }
  expect([...(processor as any).lastAssistantMessages.values()]).toEqual(['third', 'fourth']);
});

for (const evict of [false, true]) {
  test(`retiring the last file releases its ${evict ? 'evicted' : 'cached'} assistant reply`, async () => {
    const processor = new TranscriptEventProcessor('in-process', 1);
    const file: TranscriptFileContext = {};
    await processor.processEntry({ type: 'reply', session: 'first', text: 'Retire this reply' }, watch, schema, undefined, file);
    if (evict) await processor.processEntry({ type: 'context', session: 'second' }, watch, schema);
    processor.retireFileContext(file);
    expect((processor as any).lastAssistantMessages.size).toBe(0);
    expect([...(processor as any).sessions.values()].some((s: any) => s.lastAssistantMessage)).toBe(false);
  });
}

test('keeps a shared session reply until its last file retires', async () => {
  const processor = new TranscriptEventProcessor('in-process', 1);
  const first = {}, second = {};
  await processor.processEntry({ type: 'reply', session: 'shared', text: 'Still needed' }, watch, schema, undefined, first);
  await processor.processEntry({ type: 'context', session: 'shared' }, watch, schema, undefined, second);
  processor.retireFileContext(first);
  expect([...(processor as any).lastAssistantMessages.values()]).toEqual(['Still needed']);
  processor.retireFileContext(second);
  expect((processor as any).lastAssistantMessages.size).toBe(0);
});
