import { describe, expect, it } from 'bun:test';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';

const stop = { hook_event_name: 'Stop', session_id: 'stop-last-message', cwd: process.cwd() };

describe('Claude Code Stop input', () => {
  it("passes along the assistant's last message, so a summary does not depend on the transcript being written yet", () => {
    expect(claudeCodeAdapter.normalizeInput({ ...stop, last_assistant_message: 'Got it, noted.' }).lastAssistantMessage)
      .toBe('Got it, noted.');
  });

  it('drops a missing or non-string last message', () => {
    for (const value of [undefined, null, 7, { text: 'x' }]) {
      expect(claudeCodeAdapter.normalizeInput({ ...stop, last_assistant_message: value }).lastAssistantMessage).toBeUndefined();
    }
  });
});
