import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { copyBundledFiles, syncBundledSkills } from '../../src/shared/bundled-skills.js';

describe('bundled skill installation choices', () => {
  let fixture: string;
  let source: string;
  let destination: string;

  function skill(root: string, path: string, content = 'bundled skill'): string {
    const file = join(root, path, 'SKILL.md');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  }

  beforeEach(() => {
    fixture = mkdtempSync(join(tmpdir(), 'memindex-disabled-skills-'));
    source = join(fixture, 'package');
    destination = join(fixture, 'installed');
    skill(source, 'plugin/skills/mem-search');
    skill(source, 'plugin/skills/weekly-digests');
    writeFileSync(join(source, 'plugin/skills/worker-request.mjs'), 'shared skill request helper');
    skill(source, 'integrations/cursor/skills/mem-search');
    skill(source, 'integrations/cowork/skills/mem-search');
    writeFileSync(join(source, 'plugin', 'hooks.json'), '{}');
  });

  afterEach(() => rmSync(fixture, { recursive: true, force: true }));

  it('install excludes selected skills from the plugin and integration copies', () => {
    copyBundledFiles(source, destination, ' mem-search,mem-search ');

    expect(existsSync(join(destination, 'plugin/skills/mem-search'))).toBe(false);
    expect(existsSync(join(destination, 'integrations/cursor/skills/mem-search'))).toBe(false);
    expect(existsSync(join(destination, 'integrations/cowork/skills/mem-search'))).toBe(false);
    expect(readFileSync(join(destination, 'plugin/skills/weekly-digests/SKILL.md'), 'utf8')).toBe('bundled skill');
    expect(readFileSync(join(destination, 'plugin/hooks.json'), 'utf8')).toBe('{}');
    expect(existsSync(join(source, 'plugin/skills/mem-search/SKILL.md'))).toBe(true);
    expect(readFileSync(join(destination, 'plugin/skills/worker-request.mjs'), 'utf8')).toBe('shared skill request helper');
  });

  it('repair removes a newly disabled bundled skill from an existing cache and preserves custom skills', () => {
    const packagePlugin = join(source, 'plugin');
    const cache = join(destination, 'cache');
    copyBundledFiles(packagePlugin, cache, '');
    const custom = skill(cache, 'skills/my-guide', 'customer guide');

    syncBundledSkills(packagePlugin, cache, 'mem-search,my-guide');

    expect(existsSync(join(cache, 'skills/mem-search'))).toBe(false);
    expect(existsSync(join(cache, 'skills/weekly-digests/SKILL.md'))).toBe(true);
    expect(readFileSync(custom, 'utf8')).toBe('customer guide');
  });

  it('an update that drops a file from a skill leaves no stale file, so a later opt-out still removes it', () => {
    const packagePlugin = join(source, 'plugin');
    const cache = join(destination, 'cache');
    writeFileSync(join(packagePlugin, 'skills/weekly-digests/old-helper.md'), 'old helper');
    copyBundledFiles(packagePlugin, cache, '');
    expect(existsSync(join(cache, 'skills/weekly-digests/old-helper.md'))).toBe(true);

    rmSync(join(packagePlugin, 'skills/weekly-digests/old-helper.md'));
    syncBundledSkills(packagePlugin, cache, '');
    expect(existsSync(join(cache, 'skills/weekly-digests/old-helper.md'))).toBe(false);

    syncBundledSkills(packagePlugin, cache, 'weekly-digests');
    expect(existsSync(join(cache, 'skills/weekly-digests'))).toBe(false);
  });

  it('an update overlays, never replaces, a skill the user edited', () => {
    const packagePlugin = join(source, 'plugin');
    const cache = join(destination, 'cache');
    copyBundledFiles(packagePlugin, cache, '');
    writeFileSync(join(cache, 'skills/weekly-digests/my-notes.md'), 'mine');

    syncBundledSkills(packagePlugin, cache, '');

    expect(readFileSync(join(cache, 'skills/weekly-digests/my-notes.md'), 'utf8')).toBe('mine');
  });

  it('update keeps the persisted opt-out when the new package contains the disabled skill again', () => {
    const settings = join(fixture, 'settings.json');
    writeFileSync(settings, JSON.stringify({ MEMINDEX_SKILLS_DISABLED: 'mem-search' }));
    const choice = () => JSON.parse(readFileSync(settings, 'utf8')).MEMINDEX_SKILLS_DISABLED;
    copyBundledFiles(source, destination, choice());
    writeFileSync(join(source, 'plugin/skills/mem-search/SKILL.md'), 'new release');
    writeFileSync(join(source, 'plugin/skills/weekly-digests/SKILL.md'), 'updated guide');

    copyBundledFiles(source, destination, choice());

    expect(existsSync(join(destination, 'plugin/skills/mem-search'))).toBe(false);
    expect(readFileSync(join(destination, 'plugin/skills/weekly-digests/SKILL.md'), 'utf8')).toBe('updated guide');
    expect(choice()).toBe('mem-search');
  });

  it('repair restores a skill when its name is removed from the disabled list', () => {
    copyBundledFiles(source, destination, 'mem-search');
    syncBundledSkills(source, destination, '');
    expect(existsSync(join(destination, 'plugin/skills/mem-search/SKILL.md'))).toBe(true);
  });

  it('ignores path traversal and unknown names without deleting user files', () => {
    copyBundledFiles(source, destination, '');
    const custom = skill(destination, 'plugin/skills/custom', 'keep me');
    const marker = join(destination, 'marker');
    writeFileSync(marker, 'safe');

    syncBundledSkills(source, destination, '../marker,..,custom,/tmp,skills\\mem-search');

    expect(readFileSync(marker, 'utf8')).toBe('safe');
    expect(readFileSync(custom, 'utf8')).toBe('keep me');
    expect(existsSync(join(destination, 'plugin/skills/mem-search/SKILL.md'))).toBe(true);
  });

  it('preserves a user skill that has the same name as a disabled bundled skill', () => {
    const custom = skill(destination, 'plugin/skills/mem-search', 'my own memory guide');

    expect(() => syncBundledSkills(source, destination, 'mem-search')).toThrow(/differs|modified/i);
    expect(readFileSync(custom, 'utf8')).toBe('my own memory guide');
  });

  it('refuses a destination skills folder that is a symlink', () => {
    const outside = join(fixture, 'outside');
    const marker = skill(outside, 'mem-search', 'outside guide');
    mkdirSync(join(destination, 'plugin'), { recursive: true });
    symlinkSync(outside, join(destination, 'plugin/skills'), 'dir');

    expect(() => copyBundledFiles(source, destination, 'mem-search')).toThrow(/directory/i);
    expect(readFileSync(marker, 'utf8')).toBe('outside guide');
  });

  it('supports a directly installed skills directory', () => {
    copyBundledFiles(join(source, 'plugin/skills'), join(destination, 'skills'), 'mem-search');
    expect(existsSync(join(destination, 'skills/mem-search'))).toBe(false);
    expect(existsSync(join(destination, 'skills/weekly-digests/SKILL.md'))).toBe(true);
    expect(readFileSync(join(destination, 'skills/worker-request.mjs'), 'utf8')).toBe('shared skill request helper');
  });

  it('removes disabled integration skills when its source is an already filtered marketplace', () => {
    const extension = join(fixture, 'extension', 'skills');
    copyBundledFiles(join(source, 'plugin/skills'), extension, '');
    copyBundledFiles(source, destination, 'mem-search');

    copyBundledFiles(join(destination, 'plugin/skills'), extension, 'mem-search');

    expect(existsSync(join(extension, 'mem-search'))).toBe(false);
    expect(existsSync(join(extension, 'weekly-digests/SKILL.md'))).toBe(true);
  });

  it('recognises an unmodified installed skill from the preceding package when disabling it on update', () => {
    copyBundledFiles(source, destination, '');
    writeFileSync(join(source, 'plugin/skills/mem-search/SKILL.md'), 'new release');

    copyBundledFiles(source, destination, 'mem-search');

    expect(existsSync(join(destination, 'plugin/skills/mem-search'))).toBe(false);
  });
});
