import { expect, test } from 'bun:test';
import { devinAdapter } from '../../../src/cli/adapters/devin.js';
import { isToolSkipped } from '../../../src/shared/is-tool-skipped.js';

test('devin native exclusions survive canonical tool mapping in both capture filters', () => {
  {
    const input = devinAdapter.normalizeInput({ session_id: 'native-skip', cwd: '/synthetic/project', tool_name: 'exec' });
    expect(input.toolName).toBe('Bash');
    expect(isToolSkipped(input.toolName!, 'exec', input.nativeToolName)).toBe(true);
    expect(isToolSkipped(input.toolName!, 'unrelated', input.nativeToolName)).toBe(false);
  }
  {
    const input = devinAdapter.normalizeInput({ session_id: 'native-skip', cwd: '/synthetic/project', tool_name: 'notebook_edit' });
    expect(input.toolName).toBe('NotebookEdit');
    expect(isToolSkipped(input.toolName!, 'notebook_edit', input.nativeToolName)).toBe(true);
    expect(isToolSkipped(input.toolName!, 'unrelated', input.nativeToolName)).toBe(false);
  }
  {
    const input = devinAdapter.normalizeInput({ session_id: 'native-skip', cwd: '/synthetic/project', tool_name: 'todo_write' });
    expect(input.toolName).toBe('TodoWrite');
    expect(isToolSkipped(input.toolName!, 'todo_write', input.nativeToolName)).toBe(true);
    expect(isToolSkipped(input.toolName!, 'unrelated', input.nativeToolName)).toBe(false);
  }
});
