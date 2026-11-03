import { describe, expect, it } from 'bun:test';
import { getPlatformAdapter } from '../../../src/cli/adapters/index.js';
import { copilotCliAdapter } from '../../../src/cli/adapters/copilot-cli.js';

// Payloads copied from GitHub's Copilot CLI hooks reference
// (docs.github.com/en/copilot/reference/hooks-configuration).
const camelPostToolUse = {
  sessionId: 'cop-1', timestamp: 1234567890, cwd: '/work/app', toolName: 'bash',
  toolArgs: { command: 'ls' }, toolResult: { resultType: 'success', textResultForLlm: 'a.txt' },
};
const snakePostToolUse = {
  hook_event_name: 'PostToolUse', session_id: 'cop-1', timestamp: '2024-01-01T00:00:00Z', cwd: '/work/app',
  tool_name: 'edit', tool_input: { path: 'a.txt' }, tool_result: { result_type: 'success', text_result_for_llm: 'edited' },
};

describe('Copilot CLI adapter', () => {
  it('is selected for the copilot-cli platform', () => {
    expect(getPlatformAdapter('copilot-cli')).toBe(copilotCliAdapter);
  });

  it('turns a camelCase postToolUse into a tool observation', () => {
    expect(copilotCliAdapter.normalizeInput(camelPostToolUse)).toMatchObject({
      sessionId: 'cop-1', cwd: '/work/app', toolName: 'Bash', toolInput: { command: 'ls' }, toolResponse: 'a.txt',
    });
  });

  it('turns a PascalCase (snake_case) PostToolUse into a tool observation', () => {
    expect(copilotCliAdapter.normalizeInput(snakePostToolUse)).toMatchObject({
      sessionId: 'cop-1', hookEventName: 'PostToolUse', toolName: 'Edit', toolInput: { path: 'a.txt' }, toolResponse: 'edited',
    });
  });

  it('reads toolArgs sent as a JSON string, and keeps unknown tool names as they are', () => {
    const input = copilotCliAdapter.normalizeInput({ ...camelPostToolUse, toolName: 'github-mcp-server-list_issues', toolArgs: '{"repo":"a/b"}' });
    expect(input.toolName).toBe('github-mcp-server-list_issues');
    expect(input.toolInput).toEqual({ repo: 'a/b' });
  });

  it('keeps failures: postToolUseFailure error and a non-success result', () => {
    const failure = copilotCliAdapter.normalizeInput({ sessionId: 'cop-1', cwd: '/w', toolName: 'bash', toolArgs: {}, error: 'permission denied' });
    expect(failure.toolResponse).toEqual({ error: 'permission denied' });
    const denied = copilotCliAdapter.normalizeInput({ ...camelPostToolUse, toolResult: { resultType: 'denied', textResultForLlm: 'no' } });
    expect(denied.toolResponse).toEqual({ error: 'no' });
  });

  it('reads prompt, session start source and session end reason', () => {
    expect(copilotCliAdapter.normalizeInput({ sessionId: 's', cwd: '/w', prompt: 'fix the bug' })).toMatchObject({ prompt: 'fix the bug' });
    expect(copilotCliAdapter.normalizeInput({ sessionId: 's', cwd: '/w', source: 'new' }).sessionSource).toBe('startup');
    expect(copilotCliAdapter.normalizeInput({ session_id: 's', cwd: '/w', source: 'resume' }).sessionSource).toBe('resume');
    expect(copilotCliAdapter.normalizeInput({ sessionId: 's', cwd: '/w', reason: 'user_exit' }).reason).toBe('user_exit');
  });

  it('forwards the stop transcript, subagent identity and the stop re-entry flag', () => {
    expect(copilotCliAdapter.normalizeInput({ sessionId: 's', cwd: '/w', transcriptPath: '/t/events.jsonl', stop_hook_active: true }))
      .toMatchObject({ transcriptPath: '/t/events.jsonl', stopHookActive: true });
    expect(copilotCliAdapter.normalizeInput({ session_id: 's', cwd: '/w', transcript_path: '/t/e.jsonl', agent_id: 'a1', agent_type: 'explore', last_assistant_message: 'done' }))
      .toMatchObject({ transcriptPath: '/t/e.jsonl', agentId: 'a1', agentType: 'explore', lastAssistantMessage: 'done' });
    expect(copilotCliAdapter.normalizeInput({ sessionId: 's', cwd: '/w', toolName: 'bash', agentId: 'a2', agentType: 'task' }))
      .toMatchObject({ agentId: 'a2', agentType: 'task' });
  });

  it("names MemIndex's own MCP tools the way the shared handlers expect", () => {
    const name = (toolName: string) => copilotCliAdapter.normalizeInput({ sessionId: 's', cwd: '/w', toolName }).toolName;
    expect(name('memindex-mem_search')).toBe('mcp__memindex__mem_search');
    expect(name('mcp-search-save_memory')).toBe('mcp__mcp-search__save_memory');
    expect(name('github-mcp-server-list_issues')).toBe('github-mcp-server-list_issues');
  });

  it('gives file tools the file_path the shared handling reads, and names the Windows shell', () => {
    const view = copilotCliAdapter.normalizeInput({ sessionId: 's', cwd: '/w', toolName: 'view', toolArgs: { path: '/w/a.ts' } });
    expect(view.toolName).toBe('Read');
    expect(view.toolInput).toEqual({ path: '/w/a.ts', file_path: '/w/a.ts' });
    expect(copilotCliAdapter.normalizeInput({ sessionId: 's', cwd: '/w', toolName: 'powershell', toolArgs: { command: 'dir' } }).toolName).toBe('PowerShell');
  });

  it('rejects a payload without a session id', () => {
    expect(() => copilotCliAdapter.normalizeInput({ cwd: '/w', toolName: 'bash' })).toThrow();
  });

  it('answers sessionStart with additionalContext at the top level, and nothing otherwise', () => {
    expect(copilotCliAdapter.formatOutput({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'earlier work' } }))
      .toEqual({ additionalContext: 'earlier work' });
    expect(copilotCliAdapter.formatOutput({ continue: true })).toBe('');
  });
});
