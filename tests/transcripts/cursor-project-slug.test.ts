import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('Cursor transcript lookup uses runs of non-alphanumeric path characters', () => {
  const root = mkdtempSync(join(tmpdir(), 'memindex-cursor-slug-'));
  const script = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const { deriveCursorTranscriptPath } = await import(${JSON.stringify(resolve('src/cli/adapters/cursor.ts'))});
    const paths = ['/Users/test/my_project/.cache dir', 'C:\\\\Users\\\\test\\\\my_project', '/a///b..c__d'];
    const slugs = ['Users-test-my-project-cache-dir', 'C-Users-test-my-project', 'a-b-c-d'];
    const results = paths.map((cwd, i) => {
      const session = 'session-' + i;
      const slug = slugs[i];
      const directory = join(process.env.HOME, '.cursor', 'projects', slug, 'agent-transcripts', session);
      mkdirSync(directory, { recursive: true });
      const expected = join(directory, session + '.jsonl');
      writeFileSync(expected, '{}');
      return deriveCursorTranscriptPath(cwd, session) === expected;
    });
    console.log(JSON.stringify(results));
  `;
  const result = Bun.spawnSync([process.execPath, '-e', script], {
    env: { ...process.env, HOME: root, MEMINDEX_DATA_DIR: join(root, 'data'), MEMINDEX_WORKER_PORT: '39600' },
  });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString().trim())).toEqual([true, true, true]);
});
