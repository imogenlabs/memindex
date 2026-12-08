import { describe, it, expect } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  utimesSync,
  chmodSync,
} from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../src/shared/safe-remove.js';

const VERSION_CHECK_SCRIPT = join(import.meta.dir, '..', 'plugin', 'scripts', 'version-check.js');

const V181_RULES_PLACEHOLDER_BODY = `# memindex: Cross-Session Memory

*No context yet. Complete your first session and context will appear here.*

Use memindex's MCP search tools for manual memory queries.`;

function fakeInstallHome() {
  const root = mkdtempSync(join(tmpdir(), 'agy-amem415-'));
  const home = join(root, 'home');
  const plugin = join(root, 'plugin', 'memindex', 'plugin');
  mkdirSync(join(plugin, 'scripts'), { recursive: true });
  for (const script of ['hook-runner.cjs', 'mcp-server.cjs', 'worker-service.cjs']) {
    writeFileSync(join(plugin, 'scripts', script), '');
  }
  mkdirSync(join(plugin, 'skills', 'mem-search'), { recursive: true });
  writeFileSync(join(plugin, 'skills', 'mem-search', 'SKILL.md'), '---\nname: mem-search\ndescription: test\n---\n');
  writeFileSync(join(plugin, 'skills', 'worker-request.mjs'), '// helper\n');
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  mkdirSync(join(home, '.agents', 'rules'), { recursive: true });
  mkdirSync(join(home, '.agents', 'skills'), { recursive: true });
  return { root, home, plugin };
}

function runInstaller(
  home: string,
  plugin: string,
  fn: 'installAntigravityCliHooks' | 'uninstallAntigravityCliHooks',
  timeout = 10_000,
) {
  const script = `import { ${fn} } from '${join(process.cwd(), 'src/services/integrations/AntigravityCliHooksInstaller.ts')}';\nprocess.exit(await ${fn}());`;
  return spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: plugin, PATH: process.env.PATH },
    encoding: 'utf-8',
    timeout,
  });
}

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

describe('Antigravity upgrade: old rules-file placeholder cleanup on upgrade', () => {
  it.skipIf(process.platform === 'win32')('removes the v1.8.1 rules placeholder and deletes the file when nothing else remains', () => {
    for (const tag of ['memindex-context', 'agent-mem-context']) {
      const { root, home, plugin } = fakeInstallHome();
      try {
        const rulesPath = join(home, '.agents', 'rules', 'memindex-context.md');
        writeFileSync(rulesPath, `<${tag}>\n${V181_RULES_PLACEHOLDER_BODY}\n</${tag}>\n`);

        const result = runInstaller(home, plugin, 'installAntigravityCliHooks');
        expect(result.status).toBe(0);
        expect(existsSync(rulesPath)).toBe(false);
      } finally {
        removeTree(root, tmpdir());
      }
    }
  });

  it.skipIf(process.platform === 'win32')('removes the v1.8.1 rules placeholder while keeping owner content outside it', () => {
    const { root, home, plugin } = fakeInstallHome();
    try {
      const rulesPath = join(home, '.agents', 'rules', 'memindex-context.md');
      writeFileSync(
        rulesPath,
        `<memindex-context>\n${V181_RULES_PLACEHOLDER_BODY}\n</memindex-context>\n\n# Owner rule\nKeep diffs small.\n`,
      );

      const result = runInstaller(home, plugin, 'installAntigravityCliHooks');
      expect(result.status).toBe(0);
      expect(existsSync(rulesPath)).toBe(true);
      const remaining = readFileSync(rulesPath, 'utf-8');
      expect(remaining).not.toContain('No context yet');
      expect(remaining).not.toContain('Cross-Session Memory');
      expect(remaining).toContain('# Owner rule\nKeep diffs small.');
    } finally {
      removeTree(root, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('keeps the v1.8.1 rules placeholder block whole when the owner edited it', () => {
    const { root, home, plugin } = fakeInstallHome();
    try {
      const rulesPath = join(home, '.agents', 'rules', 'memindex-context.md');
      writeFileSync(
        rulesPath,
        `<memindex-context>\n${V181_RULES_PLACEHOLDER_BODY}\n\nOwner note inside block.\n</memindex-context>\n`,
      );

      const result = runInstaller(home, plugin, 'installAntigravityCliHooks');
      expect(result.status).toBe(0);
      expect(existsSync(rulesPath)).toBe(true);
      const remaining = readFileSync(rulesPath, 'utf-8');
      expect(remaining).toContain('Owner note inside block.');
      expect(remaining).toContain('# memindex: Cross-Session Memory');
    } finally {
      removeTree(root, tmpdir());
    }
  });
});

describe('Antigravity upgrade: stale skill-links lock does not spin forever', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'installer and uninstaller stop with a clear error when a stale lock cannot be removed',
    () => {
      const { root, home, plugin } = fakeInstallHome();
      const skillsDir = join(home, '.agents', 'skills');
      const lockPath = join(skillsDir, '.memindex-links.json.lock');
      try {
        // First install normally so uninstall also has a manifest to update.
        expect(runInstaller(home, plugin, 'installAntigravityCliHooks').status).toBe(0);

        mkdirSync(lockPath);
        const old = new Date(Date.now() - 120_000);
        utimesSync(lockPath, old, old);
        chmodSync(skillsDir, 0o555);

        const install = runInstaller(home, plugin, 'installAntigravityCliHooks', 2500);
        expect(install.error).toBeUndefined();
        expect(install.signal).toBeNull();
        expect(install.status).toBe(1);
        expect(install.stderr).toMatch(/stale lock|EACCES|EPERM/i);

        const uninstall = runInstaller(home, plugin, 'uninstallAntigravityCliHooks', 2500);
        expect(uninstall.error).toBeUndefined();
        expect(uninstall.signal).toBeNull();
        expect(uninstall.status).toBe(1);
        expect(uninstall.stderr).toMatch(/stale lock|EACCES|EPERM/i);
      } finally {
        try { chmodSync(skillsDir, 0o755); } catch {}
        removeTree(root, tmpdir());
      }
    },
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'version-check.js stops with a clear error instead of spinning when a stale lock cannot be removed',
    () => {
      const base = mkdtempSync(join(tmpdir(), 'vc-amem415-lock-'));
      const home = join(base, 'home');
      const skillsDir = join(home, '.agents', 'skills');
      try {
        const oldRoot = pluginVersion(base, '1.7.4');
        const newRoot = pluginVersion(base, '1.8.2');
        mkdirSync(skillsDir, { recursive: true });
        symlinkSync(join(oldRoot, 'skills', 'mem-search'), join(skillsDir, 'mem-search'), 'dir');
        writeFileSync(
          join(skillsDir, '.memindex-links.json'),
          JSON.stringify({ entries: { 'mem-search': join(oldRoot, 'skills', 'mem-search') } }),
        );
        const lockPath = join(skillsDir, '.memindex-links.json.lock');
        mkdirSync(lockPath);
        const old = new Date(Date.now() - 120_000);
        utimesSync(lockPath, old, old);
        chmodSync(skillsDir, 0o555);

        const result = spawnSync('node', [VERSION_CHECK_SCRIPT], {
          encoding: 'utf-8',
          env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: newRoot },
          timeout: 2500,
        });
        expect(result.error).toBeUndefined();
        expect(result.signal).toBeNull();
        expect(result.status).toBe(0);
        expect(result.stderr).toMatch(/stale lock|EACCES|EPERM/i);
      } finally {
        try { chmodSync(skillsDir, 0o755); } catch {}
        removeTree(base, tmpdir());
      }
    },
  );
});

describe('Antigravity upgrade: missing recorded skill link is recreated on refresh', () => {
  it.skipIf(process.platform === 'win32')('recreates a missing skill link left behind by an interrupted refresh (with pending)', () => {
    const base = mkdtempSync(join(tmpdir(), 'vc-amem415-missing-'));
    try {
      const home = join(base, 'home');
      const oldRoot = pluginVersion(base, '1.7.4');
      const newRoot = pluginVersion(base, '1.8.2');
      const skillsDir = join(home, '.agents', 'skills');
      mkdirSync(skillsDir, { recursive: true });

      // Simulate a previous refresh that recorded pending, unlinked the old link,
      // and failed before creating the new symlink.
      writeFileSync(
        join(skillsDir, '.memindex-links.json'),
        JSON.stringify({
          entries: { 'mem-search': join(newRoot, 'skills', 'mem-search') },
          pending: { 'mem-search': join(oldRoot, 'skills', 'mem-search') },
        }),
      );

      const result = spawnSync('node', [VERSION_CHECK_SCRIPT], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: newRoot },
      });
      expect(result.status).toBe(0);
      expect(readlinkSync(join(skillsDir, 'mem-search'))).toBe(join(newRoot, 'skills', 'mem-search'));
      const manifest = JSON.parse(readFileSync(join(skillsDir, '.memindex-links.json'), 'utf-8'));
      expect(manifest.entries['mem-search']).toBe(join(newRoot, 'skills', 'mem-search'));
      expect(manifest.pending['mem-search']).toBeUndefined();
    } finally {
      removeTree(base, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('recreates a missing recorded entry without touching unowned entries', () => {
    const base = mkdtempSync(join(tmpdir(), 'vc-amem415-unowned-'));
    try {
      const home = join(base, 'home');
      const oldRoot = pluginVersion(base, '1.7.4');
      const newRoot = pluginVersion(base, '1.8.2');
      mkdirSync(join(newRoot, 'skills', 'pin'), { recursive: true });
      writeFileSync(join(newRoot, 'skills', 'pin', 'SKILL.md'), '---\nname: pin\ndescription: test\n---\n');
      const skillsDir = join(home, '.agents', 'skills');
      mkdirSync(skillsDir, { recursive: true });

      // Only mem-search is owned by the manifest; pin is not in the manifest.
      writeFileSync(
        join(skillsDir, '.memindex-links.json'),
        JSON.stringify({
          entries: { 'mem-search': join(oldRoot, 'skills', 'mem-search') },
        }),
      );

      const result = spawnSync('node', [VERSION_CHECK_SCRIPT], {
        encoding: 'utf-8',
        env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: newRoot },
      });
      expect(result.status).toBe(0);
      expect(readlinkSync(join(skillsDir, 'mem-search'))).toBe(join(newRoot, 'skills', 'mem-search'));
      expect(existsSync(join(skillsDir, 'pin'))).toBe(false);
    } finally {
      removeTree(base, tmpdir());
    }
  });
});
