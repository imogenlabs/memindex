import { afterEach, describe, expect, test } from 'bun:test';
import { getPlatformAdapter } from '../../../src/cli/adapters/index.js';

const adapter = getPlatformAdapter('grok');
const keys = ['GROK_SESSION_ID', 'GROK_WORKSPACE_ROOT', 'GROK_HOOK_EVENT'];
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
afterEach(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

describe('grok hook adapter', () => {
  test('normalizes native camelCase PostToolUse fields and read paths', () => {
    const raw = { hookEventName: 'post_tool_use', sessionId: 'grok-session', cwd: '/tmp/project',
      toolName: 'read_file', toolInput: { target_file: 'src/app.ts', start_line: 4 },
      toolResult: { status: 'completed' }, toolUseId: 'call-1' };
    expect(adapter.normalizeInput(raw)).toMatchObject({ sessionId: raw.sessionId, cwd: raw.cwd,
      hookEventName: 'PostToolUse', toolName: 'Read',
      toolInput: { target_file: 'src/app.ts', file_path: 'src/app.ts', start_line: 4 },
      toolResponse: raw.toolResult, toolUseId: 'call-1' });
    expect(raw.toolInput).toEqual({ target_file: 'src/app.ts', start_line: 4 });
  });

  test('uses Grok environment fallbacks, not an unknown shared session', () => {
    process.env.GROK_SESSION_ID = 'environment-session';
    process.env.GROK_WORKSPACE_ROOT = '/tmp/workspace';
    process.env.GROK_HOOK_EVENT = 'session_start';
    expect(adapter.normalizeInput({})).toMatchObject({ sessionId: 'environment-session',
      cwd: '/tmp/workspace', hookEventName: 'SessionStart' });
    delete process.env.GROK_SESSION_ID;
    expect(() => adapter.normalizeInput({ cwd: '/tmp/project' })).toThrow('missing_session_id');
  });

  test('retains prompt, failure and assistant output without guessing a Claude transcript', () => {
    const input = adapter.normalizeInput({ sessionId: 's', workspaceRoot: '/tmp/project',
      hookEventName: 'PostToolUseFailure', toolName: 'bash', toolInput: { command: 'false' },
      error: 'exit 1', prompt: 'fix this', lastAssistantMessage: 'Fixed it' });
    expect(input).toMatchObject({ cwd: '/tmp/project', toolName: 'Bash', toolResponse: { error: 'exit 1' },
      hookEventName: 'PostToolUseFailure', prompt: 'fix this', lastAssistantMessage: 'Fixed it' });
    expect(input.transcriptPath).toBeUndefined();
  });

  test('maps Grok tools used by observation filtering and leaves other names intact', () => {
    for (const [native, common] of Object.entries({ bash: 'Bash', run_terminal_command: 'Bash', read_file: 'Read', write_file: 'Write',
      search_replace: 'Edit', grep_search: 'Grep', grep: 'Grep', glob: 'Glob', list_dir: 'LS', other_tool: 'other_tool',
      constructor: 'constructor', toString: 'toString' })) {
      expect(adapter.normalizeInput({ sessionId: 's', cwd: '/tmp/p', toolName: native }).toolName).toBe(common);
    }
  });

  test('normalizes namespaced MCP tools so memory retrieval is not recorded recursively', () => {
    expect(adapter.normalizeInput({ sessionId: 's', cwd: '/tmp/p', toolName: 'mcp-search__search' }).toolName)
      .toBe('mcp__mcp-search__search');
    expect(adapter.normalizeInput({ sessionId: 's', cwd: '/tmp/p', hookEventName: 'user_prompt_submit',
      prompt: '<user_query>\nfix this\n</user_query>' }).prompt).toBe('fix this');
    expect(adapter.normalizeInput({ sessionId: 's', cwd: '/tmp/p', hookEventName: 'session_start', source: 'new' }).sessionSource)
      .toBe('startup');
  });

  test('unwraps native use_tool calls for recursive-memory filtering and explicit memory writes', () => {
    for (const name of ['search', 'save_memory']) {
      const normalized = adapter.normalizeInput({ sessionId: 's', cwd: '/tmp/p', toolName: 'use_tool',
        toolInput: { tool_name: `mcp-search__${name}`, tool_input: { query: 'project decision' } },
        toolResult: { status: 'completed' }, toolUseId: 'inner-1' });
      expect(normalized.toolName).toBe(`mcp__mcp-search__${name}`);
      expect(normalized.toolInput).toEqual({ query: 'project decision' });
      expect(normalized.toolUseId).toBe('inner-1');
    }
  });

  test('returns plain context for the MCP subprocess consumer and stays quiet for recording hooks', () => {
    expect(adapter.formatOutput({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'digest' } })).toBe('digest');
    expect(adapter.formatOutput({})).toBe('');
  });
});
