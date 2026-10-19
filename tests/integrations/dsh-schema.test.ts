import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { matchesRule, resolveFields } from '../../src/services/transcripts/field-utils.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';

const schema = JSON.parse(readFileSync(new URL('../../integrations/dsh/transcript-schema.json', import.meta.url), 'utf8')) as TranscriptSchema;
function capture(entry: unknown) {
  return schema.events.filter(event => matchesRule(entry, event.match, schema))
    .map(event => ({ action: event.action, ...resolveFields(event.fields, entry, { schema, watch: { name: 'dsh', path: '/journal', schema } }) }));
}

it('maps checkout, human prompt, reply and settled turn to capture actions', () => {
  expect(capture({ type: 'session', id: 's', cwd: '/checkout' })).toEqual([{ action: 'session_context', cwd: '/checkout' }]);
  expect(capture({ type: 'user/message', data: { content: 'question', source: { kind: 'user' } } })).toEqual([{ action: 'user_message', message: 'question' }]);
  expect(capture({ type: 'user/message', data: { content: 'older prompt' } })).toEqual([{ action: 'user_message', message: 'older prompt' }]);
  expect(capture({ type: 'assistant/message', data: { message: { content: 'answer' } } })).toEqual([{ action: 'assistant_message', message: 'answer' }]);
  expect(capture({ type: 'turn/end' })).toEqual([{ action: 'session_end' }]);
});

it('excludes recalled prompts and memory tool calls from automatic capture', () => {
  expect(capture({ type: 'user/message', data: { content: 'memory', source: { kind: 'plugin:memindex' } } })).toEqual([]);
  expect(capture({ type: 'tool/call', data: { name: 'mem_search', callId: 'm', arguments: {} } })).toEqual([]);
  expect(capture({ type: 'tool/call', data: { name: 'read', callId: 'r', arguments: { file: 'x' } } })).toEqual([{ action: 'tool_use', toolName: 'read', toolId: 'r', toolInput: { file: 'x' } }]);
});

it('correlates both journal result encodings to their original tool call', () => {
  expect(capture({ type: 'tool/result', data: { message: { toolCallId: 'r', content: [{ type: 'text', text: 'read' }] } } })).toEqual([{ action: 'tool_result', toolId: 'r', toolResponse: [{ type: 'text', text: 'read' }] }]);
  expect(capture({ type: 'tool/result', data: { message: { content: [{ toolCallId: 'legacy', content: 'old result' }] } } })).toEqual([{ action: 'tool_result', toolId: 'legacy', toolResponse: 'old result' }]);
});
