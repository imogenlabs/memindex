import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { writeAgentsMd } from '../../src/utils/agents-md-utils.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

describe('writeAgentsMd BMP-safe sanitization', () => {
  it('replaces astral emoji code points so auto-loaded AGENTS.md contains no surrogate pairs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agents-md-bmp-'));
    dirs.push(dir);
    const agentsPath = join(dir, 'AGENTS.md');

    writeAgentsMd(agentsPath, '🔴 Fixed crash 🚀 in parser');

    const written = readFileSync(agentsPath, 'utf-8');
    expect(written).toContain('Fixed crash');
    expect(/[\uD800-\uDFFF]/.test(written)).toBe(false);
  });
});
