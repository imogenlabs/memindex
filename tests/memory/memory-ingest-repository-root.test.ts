import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { removeTree } from '../../src/shared/safe-remove.js';

test('ingest from a repository subdirectory finds notes saved for its root', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ingest-repository-'));
  try {
    const repo = join(directory, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    expect(spawnSync('git', ['init', '-q', repo]).status).toBe(0);
    const memory = join(directory, 'projects', realpathSync(repo).replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, 'decisions.md'), '# Decisions\n\nKeep notes across sessions.\n');
    const modulePath = join(import.meta.dir, '../../src/services/memory/cli.ts');
    const script = `import { runMemoryCommand } from ${JSON.stringify(modulePath)}; process.exitCode = await runMemoryCommand('ingest', ['--dry-run', '--cwd', ${JSON.stringify(join(repo, 'src'))}]);`;
    const env = { ...process.env, CLAUDE_CONFIG_DIR: directory, DO_NOT_TRACK: '1', MEMINDEX_TELEMETRY: '0' };
    delete env.CLAUDE_CODE_PROJECT_DIR_NAME;
    const child = Bun.spawnSync({ cmd: [process.execPath, '-e', script], cwd: directory, env });
    expect({ exitCode: child.exitCode, stderr: child.stderr.toString() }).toMatchObject({ exitCode: 0 });
    expect(child.stdout.toString()).toContain('TOTAL: 1 memory dirs');
  } finally { removeTree(directory, tmpdir()); }
});
