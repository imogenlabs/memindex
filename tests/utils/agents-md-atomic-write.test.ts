import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { writeAgentsMd } from '../../src/utils/agents-md-utils.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

describe('writeAgentsMd atomic write', () => {
  it('does not follow a planted AGENTS.md.tmp symlink', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agents-md-atomic-'));
    dirs.push(dir);
    const agentsPath = join(dir, 'AGENTS.md');
    const decoy = join(dir, 'decoy.txt');
    writeFileSync(decoy, 'untouched', 'utf-8');
    symlinkSync(decoy, `${agentsPath}.tmp`);

    writeAgentsMd(agentsPath, 'recent memory');

    expect(readFileSync(decoy, 'utf-8')).toBe('untouched');
    expect(readFileSync(agentsPath, 'utf-8')).toContain('recent memory');
  });
});
