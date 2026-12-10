import { expect, test } from 'bun:test';
import { geminiAdapter } from '../../../src/cli/adapters/gemini.js';
import { isToolSkipped } from '../../../src/shared/is-tool-skipped.js';

test('gemini native exclusions survive canonical tool mapping in both capture filters', () => {
  {
    const input = geminiAdapter.normalizeInput({ session_id: 'native-skip', cwd: '/synthetic/project', tool_name: 'read_file' });
    expect(input.toolName).toBe('Read');
    expect(isToolSkipped(input.toolName!, 'read_file', input.nativeToolName)).toBe(true);
    expect(isToolSkipped(input.toolName!, 'unrelated', input.nativeToolName)).toBe(false);
  }
  {
    const input = geminiAdapter.normalizeInput({ session_id: 'native-skip', cwd: '/synthetic/project', tool_name: 'run_shell_command' });
    expect(input.toolName).toBe('Bash');
    expect(isToolSkipped(input.toolName!, 'run_shell_command', input.nativeToolName)).toBe(true);
    expect(isToolSkipped(input.toolName!, 'unrelated', input.nativeToolName)).toBe(false);
  }
  {
    const input = geminiAdapter.normalizeInput({ session_id: 'native-skip', cwd: '/synthetic/project', tool_name: 'replace' });
    expect(input.toolName).toBe('Edit');
    expect(isToolSkipped(input.toolName!, 'replace', input.nativeToolName)).toBe(true);
    expect(isToolSkipped(input.toolName!, 'unrelated', input.nativeToolName)).toBe(false);
  }
});
