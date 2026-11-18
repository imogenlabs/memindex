import { describe, expect, it } from 'bun:test';
import { parseCodexRollout } from '../../src/services/transcripts/chats/codex.js';

const stamp = '2026-11-02T12:00:00Z';
const meta = { type: 'session_meta', payload: { id: 'native-session', cwd: '/work/native' } };
const task = (type: string, turnId: string) => ({ timestamp: stamp, type: 'event_msg', payload: { type, turn_id: turnId } });
const message = (role: string, text: string) => ({ timestamp: stamp, type: 'response_item', payload: { type: 'message', role, content: text } });
const read = (records: unknown[]) => parseCodexRollout([meta, ...records].map(record => JSON.stringify(record)).join('\n'), 'fallback', '/tmp/rollout.jsonl');
const prompts = (records: unknown[]) => read(records).events.filter(event => event.kind === 'prompt').map(event => event.text);

describe('Codex turns imported from another agent', () => {
  it('skips imported prompts, assistant text and tool records, then retains native turns', () => {
    const session = read([
      task('task_started', 'external-import-turn-1'), message('user', 'imported task'), message('assistant', 'imported answer'),
      { timestamp: stamp, type: 'event_msg', payload: { type: 'user_message', message: 'imported event prompt' } },
      { timestamp: stamp, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'imported-item', content: 'imported item prompt' } } },
      { timestamp: stamp, type: 'response_item', payload: { type: 'function_call', call_id: 'imported-call', name: 'shell', arguments: '{}' } },
      { timestamp: stamp, type: 'response_item', payload: { type: 'function_call_output', call_id: 'imported-call', output: 'imported result' } },
      task('task_complete', 'external-import-turn-1'),
      task('task_started', 'native-turn-1'), message('user', 'native task'), message('assistant', 'native answer'), task('task_complete', 'native-turn-1'),
    ]);
    expect(session.events.filter(event => event.kind === 'prompt').map(event => event.text)).toEqual(['native task']);
    expect(session.events.filter(event => event.kind === 'assistant').map(event => event.text)).toEqual(['native answer']);
    expect(session.events.some(event => event.kind === 'tool')).toBe(false);
  });

  it('does not let an unrelated completion end the imported turn', () => {
    expect(prompts([
      task('task_started', 'external-import-turn-1'), task('task_complete', 'different-turn'), message('user', 'still imported'),
      task('task_complete', 'external-import-turn-1'), message('user', 'native task'),
    ])).toEqual(['native task']);
  });

  it('accepts a new native start after an imported turn with no completion', () => {
    expect(prompts([
      task('task_started', 'external-import-turn-1'), message('user', 'imported'),
      task('task_started', 'native-turn-1'), message('user', 'native'),
    ])).toEqual(['native']);
  });

  it('leaves ordinary legacy turns and literal task marker text unchanged', () => {
    const text = 'explain task_started external-import-turn-1 and task_complete';
    expect(prompts([message('user', text), task('task_started', 'external-import-turn-1'), message('user', 'imported'),
      task('task_complete', 'external-import-turn-1'), message('user', 'later native')])).toEqual([text, 'later native']);
  });
});
