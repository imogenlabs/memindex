import { describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
const { checkRoot, trackedFiles } = require('../../scripts/check-repository-root.cjs');
const { checkSkillCopies } = require('../../scripts/check-skill-copies.cjs');

describe('repository hygiene', () => {
  it('rejects a planted screenshot and unexplained folder independently', () => {
    const root = mkdtempSync(join(tmpdir(), 'root-guard-'));
    execFileSync('git', ['init', '-q', root]);
    const readme = '- `README.md` — Overview\n- `src/` — Runtime';
    writeFileSync(join(root, 'README.md'), readme);
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src/index.ts'), '');
    expect(checkRoot(trackedFiles(root), readme)).toEqual([]);
    writeFileSync(join(root, 'screenshot.png'), 'fake image');
    mkdirSync(join(root, 'unexplained'));
    writeFileSync(join(root, 'unexplained/note.txt'), 'private note');
    const errors = checkRoot(trackedFiles(root), readme);
    expect(errors).toContain('Root artifact: screenshot.png');
    expect(errors).toContain('Unexplained root entry: unexplained');
    expect(checkRoot(['screenshot.png'], '- `screenshot.png` — Image')).toContain('Root artifact: screenshot.png');
  });

  it('allows hosts without skills while requiring hosts with expected copies', () => {
    const root = mkdtempSync(join(tmpdir(), 'skill-hosts-'));
    mkdirSync(join(root, 'plugin/skills/shared'), { recursive: true });
    writeFileSync(join(root, 'plugin/skills/shared/SKILL.md'), 'shared instructions');
    expect(checkSkillCopies(root, { shared: [] })).toEqual([]);
    expect(checkSkillCopies(root, { shared: ['openclaw'] })).toContain(
      `${join(root, 'integrations/openclaw/skills')}: missing skill tree`,
    );
  });

  it('detects changed, missing and extra files in hand-copied skills', () => {
    const root = mkdtempSync(join(tmpdir(), 'skill-drift-'));
    const roots = ['plugin', ...['cowork', 'cursor', 'grok-bot', 'openclaw'].map(host => `integrations/${host}`)];
    const expected = { shared: ['cowork', 'cursor', 'grok-bot', 'openclaw'] };
    for (const host of roots) {
      mkdirSync(join(root, host, 'skills/shared'), { recursive: true });
      writeFileSync(join(root, host, 'skills/shared/SKILL.md'), 'shared instructions');
    }
    expect(checkSkillCopies(root, expected)).toEqual([]);
    writeFileSync(join(root, 'integrations/cursor/skills/shared/SKILL.md'), 'drift');
    expect(checkSkillCopies(root, expected)).toContain('cursor/shared/SKILL.md: differs from plugin/skills/shared/SKILL.md');
    writeFileSync(join(root, 'plugin/skills/shared/helper.mjs'), 'new helper');
    expect(checkSkillCopies(root, expected)).toContain('openclaw/shared: missing or extra files');
    writeFileSync(join(root, 'integrations/grok-bot/skills/shared/extra.txt'), 'extra');
    expect(checkSkillCopies(root, expected)).toContain('grok-bot/shared: missing or extra files');
    expect(checkSkillCopies(root, { missing: ['cursor'] })).toContain('integrations/cursor/skills/missing: missing skill');
  });
});
