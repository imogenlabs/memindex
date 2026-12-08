import { describe, it, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, readlinkSync, lstatSync, statSync, chmodSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../src/shared/safe-remove.js';

const VERSION_CHECK_SCRIPT = join(import.meta.dir, '..', 'plugin', 'scripts', 'version-check.js');

function pluginVersion(base: string, version: string) {
  const root = join(base, 'plugins', 'cache', 'memindex', 'memindex', version);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version }));
  writeFileSync(join(root, '.install-version'), JSON.stringify({ version }));
  writeFileSync(join(root, 'scripts', 'hook-runner.cjs'), '');
  writeFileSync(join(root, 'scripts', 'mcp-server.cjs'), '');
  mkdirSync(join(root, 'skills', 'mem-search'), { recursive: true });
  writeFileSync(join(root, 'skills', 'mem-search', 'SKILL.md'), '---\nname: mem-search\ndescription: test\n---\n');
  return root;
}

describe('plugin update keeps Antigravity pointed at the new version', () => {
  // These build real symlinks, which Windows runners cannot make without Developer Mode.
  it.skipIf(process.platform === 'win32')('re-points memindex hook commands and MemIndex skill links, leaving everything else alone', () => {
    const base = mkdtempSync(join(tmpdir(), 'vc-agy-'));
    try {
      const home = join(base, 'home');
      const oldRoot = pluginVersion(base, '1.7.4');
      const newRoot = pluginVersion(base, '1.8.1');
      const oldRunner = join(oldRoot, 'scripts', 'hook-runner.cjs');
      mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
      writeFileSync(join(home, '.gemini', 'config', 'hooks.json'), JSON.stringify({
        memindex: {
          SessionStart: [{ type: 'command', command: `/bin/bun ${oldRunner} hook antigravity-cli context`, timeout: 30 }],
          PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `/bin/bun ${oldRunner} hook antigravity-cli observation` }] }],
        },
        other: { Stop: [{ type: 'command', command: `/bin/bun ${oldRunner} something-else` }] },
      }));
      mkdirSync(join(home, '.agents', 'skills'), { recursive: true });
      symlinkSync(join(oldRoot, 'skills', 'mem-search'), join(home, '.agents', 'skills', 'mem-search'), 'dir');
      writeFileSync(join(home, '.agents', 'skills', '.memindex-links.json'), JSON.stringify({ entries: {
        'mem-search': join(oldRoot, 'skills', 'mem-search'),
        // Recorded, but the owner has since replaced it with their own link.
        'handoff': join(oldRoot, 'skills', 'handoff'),
      } }));
      mkdirSync(join(newRoot, 'skills', 'handoff'), { recursive: true });
      writeFileSync(join(newRoot, 'skills', 'handoff', 'SKILL.md'), 'x');
      mkdirSync(join(base, 'owner-handoff'), { recursive: true });
      symlinkSync(join(base, 'owner-handoff'), join(home, '.agents', 'skills', 'handoff'), 'dir');
      // An owner's link into an old MemIndex folder that MemIndex did not create.
      mkdirSync(join(oldRoot, 'skills', 'pin'), { recursive: true });
      writeFileSync(join(oldRoot, 'skills', 'pin', 'SKILL.md'), 'x');
      mkdirSync(join(newRoot, 'skills', 'pin'), { recursive: true });
      writeFileSync(join(newRoot, 'skills', 'pin', 'SKILL.md'), 'x');
      symlinkSync(join(oldRoot, 'skills', 'pin'), join(home, '.agents', 'skills', 'pin'), 'dir');
      mkdirSync(join(home, '.gemini', 'antigravity'), { recursive: true });
      for (const mcp of [join(home, '.gemini', 'antigravity', 'mcp_config.json'), join(home, '.gemini', 'config', 'mcp_config.json')]) {
        writeFileSync(mcp, JSON.stringify({ mcpServers: {
          memindex: { command: '/bin/node', args: [join(oldRoot, 'scripts', 'mcp-server.cjs')] },
          other: { command: '/bin/node', args: [join(oldRoot, 'scripts', 'mcp-server.cjs')] },
        } }));
      }

      const result = spawnSync('node', [VERSION_CHECK_SCRIPT], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: newRoot },
      });
      expect(result.status).toBe(0);

      const hooks = JSON.parse(readFileSync(join(home, '.gemini', 'config', 'hooks.json'), 'utf-8'));
      const newRunner = join(newRoot, 'scripts', 'hook-runner.cjs');
      expect(hooks.memindex.SessionStart[0].command).toBe(`/bin/bun ${newRunner} hook antigravity-cli context`);
      expect(hooks.memindex.PostToolUse[0].hooks[0].command).toBe(`/bin/bun ${newRunner} hook antigravity-cli observation`);
      expect(hooks.other.Stop[0].command).toBe(`/bin/bun ${oldRunner} something-else`);
      expect(readlinkSync(join(home, '.agents', 'skills', 'mem-search'))).toBe(join(newRoot, 'skills', 'mem-search'));
      expect(readlinkSync(join(home, '.agents', 'skills', 'pin'))).toBe(join(oldRoot, 'skills', 'pin'));
      expect(readlinkSync(join(home, '.agents', 'skills', 'handoff'))).toBe(join(base, 'owner-handoff'));
      expect(JSON.parse(readFileSync(join(home, '.agents', 'skills', '.memindex-links.json'), 'utf-8')).entries['mem-search'])
        .toBe(join(newRoot, 'skills', 'mem-search'));
      for (const mcp of [join(home, '.gemini', 'antigravity', 'mcp_config.json'), join(home, '.gemini', 'config', 'mcp_config.json')]) {
        const servers = JSON.parse(readFileSync(mcp, 'utf-8')).mcpServers;
        expect(servers.memindex.args).toEqual([join(newRoot, 'scripts', 'mcp-server.cjs')]);
        expect(servers.other.args).toEqual([join(oldRoot, 'scripts', 'mcp-server.cjs')]);
      }
    } finally {
      removeTree(base, tmpdir());
    }
  });

  // These build real symlinks, which Windows runners cannot make without Developer Mode.
  it.skipIf(process.platform === 'win32')('writes through a symlinked hooks.json and keeps its permissions', () => {
    const base = mkdtempSync(join(tmpdir(), 'vc-agy-'));
    try {
      const home = join(base, 'home');
      const oldRoot = pluginVersion(base, '1.7.4');
      const newRoot = pluginVersion(base, '1.8.1');
      const shared = join(base, 'shared-hooks.json');
      writeFileSync(shared, JSON.stringify({ memindex: { Stop: [{ type: 'command', command: `/bin/bun ${join(oldRoot, 'scripts', 'hook-runner.cjs')} hook antigravity-cli summarize` }] } }));
      chmodSync(shared, 0o600);
      mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
      symlinkSync(shared, join(home, '.gemini', 'config', 'hooks.json'));
      const result = spawnSync('node', [VERSION_CHECK_SCRIPT], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: newRoot },
      });
      expect(result.status).toBe(0);
      expect(lstatSync(join(home, '.gemini', 'config', 'hooks.json')).isSymbolicLink()).toBe(true);
      expect(readFileSync(shared, 'utf-8')).toContain(join(newRoot, 'scripts', 'hook-runner.cjs'));
      expect(statSync(shared).mode & 0o777).toBe(0o600);
    } finally {
      removeTree(base, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('finishes a relink that an earlier refresh left half done', () => {
    const base = mkdtempSync(join(tmpdir(), 'vc-agy-'));
    try {
      const home = join(base, 'home');
      const oldRoot = pluginVersion(base, '1.7.4');
      const newRoot = pluginVersion(base, '1.8.1');
      const skills = join(home, '.agents', 'skills');
      mkdirSync(skills, { recursive: true });
      // The manifest already names the new target, but the link still points at the old one.
      symlinkSync(join(oldRoot, 'skills', 'mem-search'), join(skills, 'mem-search'), 'dir');
      writeFileSync(join(skills, '.memindex-links.json'), JSON.stringify({
        entries: { 'mem-search': join(newRoot, 'skills', 'mem-search') },
        pending: { 'mem-search': join(oldRoot, 'skills', 'mem-search') },
      }));
      const result = spawnSync('node', [VERSION_CHECK_SCRIPT], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: newRoot },
      });
      expect(result.status).toBe(0);
      expect(readlinkSync(join(skills, 'mem-search'))).toBe(join(newRoot, 'skills', 'mem-search'));
      const manifest = JSON.parse(readFileSync(join(skills, '.memindex-links.json'), 'utf-8'));
      expect(manifest.entries['mem-search']).toBe(join(newRoot, 'skills', 'mem-search'));
      expect(manifest.pending['mem-search']).toBeUndefined();
    } finally {
      removeTree(base, tmpdir());
    }
  });

  it('changes nothing when Antigravity has no MemIndex hooks', () => {
    const base = mkdtempSync(join(tmpdir(), 'vc-agy-'));
    try {
      const home = join(base, 'home');
      const newRoot = pluginVersion(base, '1.8.1');
      mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
      const untouched = JSON.stringify({ other: { Stop: [{ type: 'command', command: 'x /old/scripts/hook-runner.cjs' }] } });
      writeFileSync(join(home, '.gemini', 'config', 'hooks.json'), untouched);
      const result = spawnSync('node', [VERSION_CHECK_SCRIPT], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: newRoot },
      });
      expect(result.status).toBe(0);
      expect(readFileSync(join(home, '.gemini', 'config', 'hooks.json'), 'utf-8')).toBe(untouched);
    } finally {
      removeTree(base, tmpdir());
    }
  });
});
