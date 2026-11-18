import { describe, expect, it } from 'bun:test';
import { parseCodexRollout } from '../../src/services/transcripts/chats/codex.js';

const PARENT = '11111111-1111-1111-1111-111111111111';
const CHILD = '22222222-2222-2222-2222-222222222222';
const stamp = '2026-11-02T12:00:00Z';
const meta = (id: unknown, version: unknown = '0.160.0', forked: string | null = PARENT) => ({
  timestamp: stamp, type: 'session_meta', payload: { id, cwd: '/work/child', cli_version: version, forked_from_id: forked },
});
const settings = (threadId: string) => ({ timestamp: stamp, type: 'event_msg', payload: { type: 'thread_settings_applied', thread_id: threadId } });
const prompt = (text: string) => ({ timestamp: stamp, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
const parse = (records: unknown[]) => parseCodexRollout(records.map(record => JSON.stringify(record)).join('\n'), 'fallback', '/tmp/rollout.jsonl');
const prompts = (records: unknown[]) => parse(records).events.filter(event => event.kind === 'prompt').map(event => event.text);

describe('Codex fork ownership', () => {
  for (const version of ['0.154.0', '0.160.0']) {
    it(`skips copied parent records until the child owns its settings (${version})`, () => {
      const session = parse([
        meta(CHILD, version), meta(PARENT), settings(PARENT), prompt('copied task'),
        { timestamp: stamp, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'inherited-item', content: 'copied item task' } } },
        { timestamp: stamp, type: 'response_item', payload: { type: 'function_call', call_id: 'copied-tool', name: 'shell', arguments: '{}' } },
        { timestamp: stamp, type: 'response_item', payload: { type: 'function_call_output', call_id: 'copied-tool', output: 'copied result' } },
        settings(CHILD), prompt('child task'), settings(CHILD), prompt('later task'),
      ]);
      expect(session.sessionId).toBe(CHILD);
      expect(session.events.filter(event => event.kind === 'prompt').map(event => event.text)).toEqual(['child task', 'later task']);
      expect(session.events.every(event => event.kind !== 'tool')).toBe(true);
    });
  }

  it('keeps a partial fork without its child settings empty', () => {
    expect(prompts([meta(CHILD), meta(PARENT), settings(PARENT), prompt('copied task')])).toEqual([]);
  });

  for (const version of [undefined, 'invalid', '0.100.0', '0.154.0-alpha.1', '0.160.0-rc.1']) {
    it(`keeps legacy prompts when creator version is ${String(version)}`, () => {
      const header = meta(CHILD);
      header.payload.cli_version = version;
      expect(prompts([header, meta(PARENT), prompt('earlier child task'), settings(CHILD), prompt('later child task')]))
        .toEqual(['earlier child task', 'later child task']);
    });
  }

  it('does not use a copied header to replace a canonical header with an invalid ID', () => {
    for (const id of [undefined, '', 17]) {
      const session = parse([meta(id), meta(PARENT), settings(PARENT), prompt('child task')]);
      expect(session.sessionId).toBe('fallback');
      expect(session.events.filter(event => event.kind === 'prompt').map(event => event.text)).toEqual(['child task']);
    }
  });

  it('keeps independent native sessions separate even when their prompts match', () => {
    const parent = parse([meta(PARENT, '0.160.0', null), settings(PARENT), prompt('same task')]);
    const child = parse([meta(CHILD), settings(CHILD), prompt('same task')]);
    const first = parent.events.find(event => event.kind === 'prompt');
    const second = child.events.find(event => event.kind === 'prompt');
    expect(first?.kind === 'prompt' && first.uuid).not.toBe(second?.kind === 'prompt' && second.uuid);
  });
});
