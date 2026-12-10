import { expect, test } from 'bun:test';
import { TranscriptEventProcessor } from '../../src/services/transcripts/processor.js';
import type { TranscriptSchema, WatchTarget } from '../../src/services/transcripts/types.js';

const schema: TranscriptSchema = {
  name: 'idle-cap', sessionIdPath: 'session', events: [
    { name: 'context', match: { path: 'type', equals: 'meta' }, action: 'session_context', fields: { cwd: 'cwd' } },
  ],
};
const watch: WatchTarget = { name: 'idle-cap', path: '/unused', schema };

test('forgets least recently used idle transcript sessions without dropping pending tools', async () => {
  const processor = new TranscriptEventProcessor('in-process', 2);
  const record = (session: string) => processor.processEntry({ type: 'meta', session, cwd: '/work/project' }, watch, schema);
  await record('first');
  await record('second');
  await record('first');
  await record('third');
  const sessions = (processor as any).sessions as Map<string, { pendingTools?: Map<string, unknown> }>;
  expect([...sessions.keys()]).toEqual(['idle-cap:first', 'idle-cap:third']);
  sessions.get('idle-cap:first')!.pendingTools = new Map([['tool', {}]]);
  await record('fourth');
  expect([...sessions.keys()]).toEqual(['idle-cap:first', 'idle-cap:fourth']);
  sessions.get('idle-cap:fourth')!.pendingTools = new Map([['tool', {}]]);
  await record('fresh');
  expect([...sessions.keys()]).toEqual(['idle-cap:first', 'idle-cap:fourth', 'idle-cap:fresh']);
});
