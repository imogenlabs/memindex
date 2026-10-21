import { describe, it, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

describe('cwdToDashed — non-alphanumeric components', () => {
  it('replaces underscores with dashes (matches Claude Code encoding)', async () => {
    const { cwdToDashed } = await import('../../src/services/context/ObservationCompiler.js');
    expect(cwdToDashed('/Users/jane/my_project')).toBe('-Users-jane-my-project');
  });

  it('encodes a real macOS temp cwd exactly as Claude Code does', async () => {
    const { cwdToDashed } = await import('../../src/services/context/ObservationCompiler.js');
    expect(cwdToDashed('/private/var/folders/m8/w_4jf2z54834ck071hw71p280000gn/T/proj')).toBe(
      '-private-var-folders-m8-w-4jf2z54834ck071hw71p280000gn-T-proj',
    );
  });

  it('still handles the slash/dot cases from #2401', async () => {
    const { cwdToDashed } = await import('../../src/services/context/ObservationCompiler.js');
    expect(cwdToDashed('/Users/john.doe/my-project')).toBe('-Users-john-doe-my-project');
  });

  it('turns a space and each UTF-16 half of an emoji into its own dash', async () => {
    const { cwdToDashed } = await import('../../src/services/context/ObservationCompiler.js');
    expect(cwdToDashed('/Users/jane/my repo 🧠/x')).toBe('-Users-jane-my-repo----x');
    expect(cwdToDashed('/Users/jane/.superset/worktrees/memindex 🧠/pollen-direction')).toBe(
      '-Users-jane--superset-worktrees-memindex----pollen-direction',
    );
  });

  it('cuts a name longer than 200 characters to 200 plus a hash of the raw cwd', async () => {
    const { cwdToDashed } = await import('../../src/services/context/ObservationCompiler.js');
    expect(cwdToDashed('/' + 'a'.repeat(199))).toBe('-' + 'a'.repeat(199));
    expect(cwdToDashed('/' + 'a'.repeat(200))).toBe('-' + 'a'.repeat(199) + '-b6ymvl');
    expect(cwdToDashed('/srv/' + 'deep/'.repeat(50) + 'repo')).toBe('-srv-' + 'deep-'.repeat(39) + '-wv1om1');
  });
});

const transcriptLookupFixture = String.raw`
  import { mkdirSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { getPriorSessionMessages } from './src/services/context/ObservationCompiler.ts';
  const onDiskNameByCwd = {
    '/Users/john.doe/some-project': '-Users-john-doe-some-project',
    '/Users/jane/my_project': '-Users-jane-my-project',
    '/Users/jane/.superset/worktrees/memindex \u{1F9E0}/pollen-direction': '-Users-jane--superset-worktrees-memindex----pollen-direction',
  };
  const assistantMessageByOnDiskName = {};
  for (const [cwd, onDiskName] of Object.entries(onDiskNameByCwd)) {
    const projectDir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', onDiskName);
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(join(projectDir, 'prior-session.jsonl'), JSON.stringify({
      type: 'assistant', message: { content: [{ type: 'text', text: 'Prior reply stored in ' + onDiskName }] },
    }) + '\n');
    assistantMessageByOnDiskName[onDiskName] = getPriorSessionMessages(
      [{ memory_session_id: 'prior-session' }], { showLastMessage: true }, 'current-session', cwd,
    ).assistantMessage;
  }
  console.log(JSON.stringify(assistantMessageByOnDiskName));
`;

describe('getPriorSessionMessages — cwds Claude Code encodes', () => {
  it('finds the prior transcript for dotted, underscored, and space-and-emoji cwds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'memindex-cwd-encoding-'));
    try {
      const run = Bun.spawnSync([process.execPath, '-e', transcriptLookupFixture], {
        cwd: join(import.meta.dir, '../..'),
        env: { ...process.env, MEMINDEX_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'config') },
        stdout: 'pipe', stderr: 'pipe',
      });
      if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
      const found = JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);
      expect(found).toEqual({
        '-Users-john-doe-some-project': 'Prior reply stored in -Users-john-doe-some-project',
        '-Users-jane-my-project': 'Prior reply stored in -Users-jane-my-project',
        '-Users-jane--superset-worktrees-memindex----pollen-direction':
          'Prior reply stored in -Users-jane--superset-worktrees-memindex----pollen-direction',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
