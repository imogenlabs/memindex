import { describe, it, expect } from 'bun:test';
import { claudeCodeAdapter } from '../../../src/cli/adapters/claude-code.js';

describe('claudeCodeAdapter.normalizeInput — stop_hook_active', () => {
  const base = { session_id: 's1', cwd: '/tmp' };

  it('ignores stop_hook_active: memindex never blocks a stop, so the flag never marks its own loop', () => {
    expect(claudeCodeAdapter.normalizeInput({ ...base, stop_hook_active: true }).stopHookActive).toBeUndefined();
    expect(claudeCodeAdapter.normalizeInput({ ...base, stop_hook_active: false }).stopHookActive).toBeUndefined();
    expect(claudeCodeAdapter.normalizeInput(base).stopHookActive).toBeUndefined();
  });
});
