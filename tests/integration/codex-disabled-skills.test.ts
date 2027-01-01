import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { resolvePluginMarketplaceRoot } from '../../src/services/integrations/CodexCliInstaller.js';

describe('Codex marketplace with bundled skills disabled', () => {
  let fixture: string;
  let previous: string | undefined;

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-codex-disabled-skills-'));
    previous = process.env.MEMINDEX_SKILLS_DISABLED;
    for (const file of [
      '.agents/plugins/marketplace.json',
      'plugin/.codex-plugin/plugin.json',
      'plugin/.mcp.json',
      'plugin/hooks/codex-hooks.json',
      'integrations/codex-hooks/.codex-plugin/plugin.json',
      'integrations/codex-hooks/hooks/codex-hooks.json',
    ]) {
      const path = join(fixture, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '{}');
    }
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.MEMINDEX_SKILLS_DISABLED;
    else process.env.MEMINDEX_SKILLS_DISABLED = previous;
    rmSync(fixture, { recursive: true, force: true });
  });

  it('accepts a marketplace whose mem-search skill was explicitly disabled', () => {
    process.env.MEMINDEX_SKILLS_DISABLED = 'weekly-digests, mem-search';
    expect(resolvePluginMarketplaceRoot(fixture)).toBe(fixture);
  });

  it('still refuses an unexpectedly missing mem-search skill', () => {
    process.env.MEMINDEX_SKILLS_DISABLED = 'weekly-digests';
    expect(() => resolvePluginMarketplaceRoot(fixture)).toThrow(/mem-search/);
  });
});
