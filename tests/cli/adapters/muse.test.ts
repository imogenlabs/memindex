import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getPlatformAdapter } from '../../../src/cli/adapters/index.js';
import { museAdapter } from '../../../src/cli/adapters/muse.js';

const originalSessionId = process.env.MUSE_SESSION_ID;
beforeEach(() => { delete process.env.MUSE_SESSION_ID; });
afterEach(() => {
  if (originalSessionId === undefined) delete process.env.MUSE_SESSION_ID;
  else process.env.MUSE_SESSION_ID = originalSessionId;
});

// Constructed from the installed CLI's PostToolBatchCall field metadata.
// The authenticated PostToolBatch wire event has not been captured.
const batch = {
  hook_event_name: 'PostToolBatch', session_id: 'muse-session', cwd: '/tmp/muse-project',
  tool_calls: [
    { tool_name: 'Shell', tool_input: { command: 'pwd' }, tool_use_id: 'call-1', tool_response: { stdout: '/tmp/muse-project' } },
    { tool_name: 'Read', tool_input: { path: 'README.md' }, tool_use_id: 'call-2', tool_response: 'hello' },
  ],
};

describe('Muse Code adapter', () => {
  it('selects the muse adapter for the hook muse platform', () => {
    expect(getPlatformAdapter('muse')).toBe(museAdapter);
  });

  it('splits PostToolBatch in order with per-call inputs, responses and replay identities', () => {
    const before = JSON.stringify(batch);
    const inputs = museAdapter.normalizeInputs!(batch);
    expect(inputs).toHaveLength(2);
    expect(inputs.map(input => [input.sessionId, input.cwd, input.toolName, input.toolUseId])).toEqual([
      ['muse-session', '/tmp/muse-project', 'Shell', 'call-1'],
      ['muse-session', '/tmp/muse-project', 'Read', 'call-2'],
    ]);
    expect(inputs[0].toolInput).toEqual({ command: 'pwd' });
    expect(inputs[0].toolResponse).toEqual({ stdout: '/tmp/muse-project' });
    expect(inputs[1].toolInput).toEqual({ path: 'README.md' });
    expect(inputs[1].toolResponse).toBe('hello');
    expect(JSON.stringify(batch)).toBe(before);
  });

  it('keeps failed and falsey tool responses and ignores malformed entries without losing later calls', () => {
    const inputs = museAdapter.normalizeInputs!({ ...batch, tool_calls: [
      null, {}, { tool_name: 7 }, ...batch.tool_calls,
      { tool_name: 'Shell', tool_input: {}, tool_use_id: 'call-3', tool_response: { error: 'permission denied' } },
      { tool_name: 'Flag', tool_input: {}, tool_use_id: 'call-4', tool_response: false },
    ] });
    expect(inputs.map(input => input.toolUseId)).toEqual(['call-1', 'call-2', 'call-3', 'call-4']);
    expect(inputs[2].toolResponse).toEqual({ error: 'permission denied' });
    expect(inputs[3].toolResponse).toBe(false);
  });

  it('does not accept a batch as a single observation or capture a malformed batch', () => {
    expect(() => museAdapter.normalizeInput(batch)).toThrow();
    for (const tool_calls of [undefined, null, {}, 'calls']) {
      expect(() => museAdapter.normalizeInputs!({ ...batch, tool_calls })).toThrow();
    }
    expect(museAdapter.normalizeInputs!({ ...batch, tool_calls: [] })).toEqual([]);
  });

  it('rejects missing session identity and invalid cwd instead of mixing sessions', () => {
    for (const session_id of [undefined, null, '', 7]) {
      expect(() => museAdapter.normalizeInput({ session_id, cwd: '/tmp/muse-project' })).toThrow();
    }
    expect(() => museAdapter.normalizeInput({ session_id: 'muse-session', cwd: '' })).toThrow();
  });

  it('normalizes session and prompt events without treating them as tool observations', () => {
    const start = { hook_event_name: 'SessionStart', session_id: 'muse-session', cwd: '/tmp/muse-project', source: 'startup' };
    expect(museAdapter.normalizeInputs!(start)).toEqual([museAdapter.normalizeInput(start)]);
    expect(museAdapter.normalizeInput(start)).toMatchObject({ sessionId: 'muse-session', cwd: '/tmp/muse-project', hookEventName: 'SessionStart' });
    expect(museAdapter.normalizeInput({ ...start, hook_event_name: 'UserPromptSubmit', prompt: 'fix this' }).prompt).toBe('fix this');
    expect(museAdapter.normalizeInput({ ...start, hook_event_name: 'UserPromptSubmit', user_input: 'native prompt' }).prompt).toBe('native prompt');
  });

  it('uses the native MUSE_SESSION_ID fallback while preferring explicit payload identity', () => {
    process.env.MUSE_SESSION_ID = 'native-session';
    expect(museAdapter.normalizeInput({}).sessionId).toBe('native-session');
    expect(museAdapter.normalizeInput({}).cwd).toBe(process.cwd());
    expect(museAdapter.normalizeInput({ session_id: 'explicit-session' }).sessionId).toBe('explicit-session');
  });

  it('emits only the native additionalContext envelope and keeps terminal diagnostics out of it', () => {
    expect(museAdapter.formatOutput({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Earlier decision' }, systemMessage: 'terminal-only' }))
      .toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Earlier decision' } });
    expect(museAdapter.formatOutput({ systemMessage: 'terminal-only' })).toBe('');
    expect(museAdapter.formatOutput({ continue: true, suppressOutput: true })).toBe('');
  });
});
