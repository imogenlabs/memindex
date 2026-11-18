import { describe, it, expect, beforeEach, afterEach, afterAll, mock } from 'bun:test';
import { CLAUDE_CONFIG_DIR, MARKETPLACE_ROOT, OBSERVER_SESSIONS_DIR } from '../../src/shared/paths.js';
import { join, normalize } from 'path';

import * as realHookSettings from '../../src/shared/hook-settings.js';
const realHookSettingsSnapshot = { ...realHookSettings };

let excludedProjects = '';
mock.module('../../src/shared/hook-settings.js', () => ({
  loadFromFileOnce: () => ({ MEMINDEX_EXCLUDED_PROJECTS: excludedProjects }),
}));

afterAll(() => {
  mock.module('../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
});

const { shouldTrackProject } = await import('../../src/shared/should-track-project.js');

const PLUGINS_DIR_NAME = 'plugins';
const PLUGIN_CACHE_DIR_NAME = 'cache';
const MEMINDEX_PLUGIN_OWNER = 'memindex';
const MEMINDEX_PLUGIN_NAME = 'memindex';
const PLUGIN_VERSION_DIR_NAME = '13.12.4';
const PLUGIN_RUNTIME_DIR_NAME = 'plugin';
const PLUGIN_SCRIPTS_DIR_NAME = 'scripts';

describe('shouldTrackProject — path normalization', () => {
  let savedInternal: string | undefined;

  beforeEach(() => {
    excludedProjects = '';
    savedInternal = process.env.MEMINDEX_INTERNAL;
    delete process.env.MEMINDEX_INTERNAL;
  });

  afterEach(() => {
    if (savedInternal !== undefined) {
      process.env.MEMINDEX_INTERNAL = savedInternal;
    } else {
      delete process.env.MEMINDEX_INTERNAL;
    }
  });

  it('returns false when cwd matches OBSERVER_SESSIONS_DIR with forward slashes', () => {
    const forwardSlash = OBSERVER_SESSIONS_DIR.replace(/\\/g, '/');
    expect(shouldTrackProject(forwardSlash)).toBe(false);
  });

  it('returns false when cwd is a subdirectory of OBSERVER_SESSIONS_DIR (mixed separators)', () => {
    const forwardSlash = OBSERVER_SESSIONS_DIR.replace(/\\/g, '/');
    expect(shouldTrackProject(forwardSlash + '/some-session')).toBe(false);
  });

  it('returns false when cwd matches OBSERVER_SESSIONS_DIR exactly (native separators)', () => {
    expect(shouldTrackProject(OBSERVER_SESSIONS_DIR)).toBe(false);
  });

  it('returns false when cwd is inside the installed plugin cache', () => {
    const pluginVersionDir = join(
      CLAUDE_CONFIG_DIR,
      PLUGINS_DIR_NAME,
      PLUGIN_CACHE_DIR_NAME,
      MEMINDEX_PLUGIN_OWNER,
      MEMINDEX_PLUGIN_NAME,
      PLUGIN_VERSION_DIR_NAME,
    );

    expect(shouldTrackProject(pluginVersionDir)).toBe(false);
    expect(shouldTrackProject(join(pluginVersionDir, PLUGIN_RUNTIME_DIR_NAME, PLUGIN_SCRIPTS_DIR_NAME))).toBe(false);
  });

  it('returns false when cwd is inside the marketplace plugin runtime', () => {
    const marketplacePluginDir = join(MARKETPLACE_ROOT, PLUGIN_RUNTIME_DIR_NAME);

    expect(shouldTrackProject(marketplacePluginDir)).toBe(false);
    expect(shouldTrackProject(join(marketplacePluginDir, PLUGIN_SCRIPTS_DIR_NAME))).toBe(false);
  });

  for (const [label, root] of [
    ['observer sessions', OBSERVER_SESSIONS_DIR],
    ['plugin cache', join(CLAUDE_CONFIG_DIR, PLUGINS_DIR_NAME, PLUGIN_CACHE_DIR_NAME, MEMINDEX_PLUGIN_OWNER, MEMINDEX_PLUGIN_NAME)],
    ['marketplace runtime', join(MARKETPLACE_ROOT, PLUGIN_RUNTIME_DIR_NAME)],
  ]) {
    for (const name of ['..cache', '...']) {
      it(`does not track ${label} descendants whose first component is ${name}`, () => {
        expect(shouldTrackProject(join(root, name))).toBe(false);
        expect(shouldTrackProject(join(root, name, 'nested'))).toBe(false);
      });
    }

    it(`keeps a sibling of ${label} eligible for tracking`, () => {
      expect(shouldTrackProject(join(root, '..', 'ordinary-project'))).toBe(true);
      expect(shouldTrackProject(`${root}-sibling`)).toBe(true);
    });
  }

  it('returns true for an unrelated project path', () => {
    const unrelated = normalize('/tmp/my-project');
    expect(shouldTrackProject(unrelated)).toBe(true);
  });

  it('does not track excluded descendants whose directory names contain line terminators', () => {
    excludedProjects = '/workspace/private/**';
    for (const separator of ['\n', '\r', '\u2028', '\u2029']) {
      expect(shouldTrackProject(`/workspace/private/team${separator}one/project`)).toBe(false);
      expect(shouldTrackProject(`/workspace/public/team${separator}one/project`)).toBe(true);
    }
  });

  it('returns false when MEMINDEX_INTERNAL is set', () => {
    process.env.MEMINDEX_INTERNAL = '1';
    expect(shouldTrackProject('/any/path')).toBe(false);
  });
});
