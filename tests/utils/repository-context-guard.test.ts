import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { injectContextIntoMarkdownFile } from '../../src/utils/context-injection.js';
import { writeContextFile } from '../../src/utils/cursor-utils.js';
import { writeClaudeMdToFolder } from '../../src/utils/claude-md-utils.js';
import { writeWindsurfContextFile } from '../../src/services/integrations/WindsurfHooksInstaller.js';

function fixture(source: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'context-write-'));
  mkdirSync(join(root, '.git'));
  if (source) {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'memindex' }));
    mkdirSync(join(root, 'src/services'), { recursive: true });
    writeFileSync(join(root, 'src/services/worker-service.ts'), '');
  }
  return root;
}

describe('source repository context writes', () => {
  it('refuses generated context at the root and in nested folders', async () => {
    const root = fixture(true);
    const nested = join(root, 'docs');
    mkdirSync(nested);
    writeFileSync(join(nested, 'CLAUDE.md'), 'Maintainer instructions\n');
    injectContextIntoMarkdownFile(join(root, 'WARP.md'), 'private context');
    injectContextIntoMarkdownFile(join(root, '.agent/rules/memory.md'), 'private context');
    writeClaudeMdToFolder(nested, 'private context');
    writeWindsurfContextFile(root, 'private context');
    writeContextFile(root, 'private context');
    expect(existsSync(join(root, 'WARP.md'))).toBe(false);
    expect(existsSync(join(root, '.agent'))).toBe(false);
    expect(existsSync(join(root, '.windsurf'))).toBe(false);
    expect(existsSync(join(root, '.cursor'))).toBe(false);
    expect(await Bun.file(join(nested, 'CLAUDE.md')).text()).toBe('Maintainer instructions\n');
  });

  it('protects a source checkout reached through a symlink', () => {
    const root = fixture(true);
    const alias = join(fixture(false), 'checkout');
    symlinkSync(root, alias);
    injectContextIntoMarkdownFile(join(alias, 'WARP.md'), 'private context');
    expect(existsSync(join(root, 'WARP.md'))).toBe(false);
  });

  it('refuses a source context path that links out to a consumer file', async () => {
    const source = fixture(true);
    const target = join(fixture(false), 'notes.md');
    writeFileSync(target, 'Keep these notes\n');
    symlinkSync(target, join(source, 'WARP.md'));
    injectContextIntoMarkdownFile(join(source, 'WARP.md'), 'private context');
    expect(await Bun.file(target).text()).toBe('Keep these notes\n');
  });

  it('still writes context in a consumer project', () => {
    const root = fixture(false);
    injectContextIntoMarkdownFile(join(root, 'WARP.md'), 'remembered work');
    writeClaudeMdToFolder(root, 'remembered work');
    writeWindsurfContextFile(root, 'remembered work');
    writeContextFile(root, 'remembered work');
    expect(existsSync(join(root, 'WARP.md'))).toBe(true);
    expect(existsSync(join(root, 'CLAUDE.md'))).toBe(true);
    expect(existsSync(join(root, '.windsurf/rules/memindex-context.md'))).toBe(true);
    expect(existsSync(join(root, '.cursor/rules/memindex-context.mdc'))).toBe(true);
  });
});
