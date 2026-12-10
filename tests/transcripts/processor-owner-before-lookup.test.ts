import { expect, test, spyOn } from 'bun:test';
import { TranscriptEventProcessor } from '../../src/services/transcripts/processor.js';
import * as ingest from '../../src/services/worker/http/shared.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';

test('a second file claims its session before project lookup yields so retirement keeps the summary reply', async () => {
  const schema: TranscriptSchema = { name: 'owner-race', sessionIdPath: 'session', events: [
    { name: 'reply', match: { path: 'type', equals: 'reply' }, action: 'assistant_message', fields: { message: 'text' } },
    { name: 'end', match: { path: 'type', equals: 'end' }, action: 'session_end' },
  ] };
  const watch = { name: 'owner-race', path: '/unused', project: 'fixture', schema };
  const processor = new TranscriptEventProcessor();
  const first = {}, second = {};
  let summary: unknown;
  const transport = spyOn(ingest, 'ingestSummarize').mockImplementation(async payload => { summary = payload; return { status: 'accepted' }; });
  try {
    await processor.processEntry({ type: 'reply', session: 'shared', text: 'Keep this final reply' }, watch, schema, undefined, first);
    const ending = processor.processEntry({ type: 'end', session: 'shared' }, watch, schema, undefined, second);
    processor.retireFileContext(first);
    await ending;
    expect(summary).toMatchObject({ lastAssistantMessage: 'Keep this final reply' });
    processor.retireFileContext(second);
    expect((processor as any).sessionFileOwners.size).toBe(0);
  } finally { transport.mockRestore(); }
});
