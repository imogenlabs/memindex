import { describe, it, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, lstatSync, readlinkSync, symlinkSync, unlinkSync, utimesSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { antigravityCliAdapter } from '../src/cli/adapters/antigravity-cli.js';
import { setActiveHookType } from '../src/shared/worker-utils.js';
import { removeTree } from '../src/shared/safe-remove.js';

describe('Antigravity session-start memory uses the step agy delivers', () => {
  afterEach(() => setActiveHookType(''));

  // Measured on agy 1.5.25: a SessionStart output holding a systemMessage step
  // (with or without metadata.user_markdown) is dropped whole, memory included,
  // in both -p and interactive mode; an ephemeralMessage step reaches the model.
  it('sends SessionStart context as an ephemeralMessage step', () => {
    setActiveHookType('context');
    const out = antigravityCliAdapter.formatOutput({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'past context' },
    });
    expect(out).toEqual({ injectSteps: [{ ephemeralMessage: 'past context' }] });
    expect(JSON.stringify(out)).not.toContain('systemMessage');
  });

  it('shows nothing when a session starts with no memory', () => {
    setActiveHookType('context');
    expect(antigravityCliAdapter.formatOutput({ continue: true, suppressOutput: true })).toEqual({});
  });
});

describe('Antigravity install: no placeholder, MemIndex commands under /', () => {
  const PLACEHOLDER = '<memindex-context>\n# Memory Context from Past Sessions\n\n*No context yet. Complete your first session and context will appear here.*\n</memindex-context>\n';

  function fakeHome() {
    const root = mkdtempSync(join(tmpdir(), 'agy-install-'));
    const home = join(root, 'home');
    const plugin = join(root, 'plugin', 'memindex', 'plugin');
    mkdirSync(join(plugin, 'scripts'), { recursive: true });
    for (const script of ['hook-runner.cjs', 'mcp-server.cjs', 'worker-service.cjs']) {
      writeFileSync(join(plugin, 'scripts', script), '');
    }
    for (const skill of ['mem-search', 'pin', 'handoff']) {
      mkdirSync(join(plugin, 'skills', skill), { recursive: true });
      writeFileSync(join(plugin, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: test\n---\n`);
    }
    writeFileSync(join(plugin, 'skills', 'worker-request.mjs'), '// helper\n');
    // An owner's own link whose path happens to look like MemIndex's.
    const ownerSkill = join(root, 'work', 'memindex', 'skills', 'handoff');
    mkdirSync(ownerSkill, { recursive: true });
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
    mkdirSync(join(home, '.agents', 'rules'), { recursive: true });
    mkdirSync(join(home, '.agents', 'skills', 'pin'), { recursive: true });
    writeFileSync(join(home, '.agents', 'skills', 'pin', 'SKILL.md'), 'the owner\'s own skill\n');
    writeFileSync(join(home, '.gemini', 'GEMINI.md'), `# My rules\n\n${PLACEHOLDER}`);
    writeFileSync(join(home, '.agents', 'rules', 'memindex-context.md'), `${PLACEHOLDER}\n# My rule\nKeep tabs.\n`);
    symlinkSync(ownerSkill, join(home, '.agents', 'skills', 'handoff'), 'dir');
    return { root, home, plugin, ownerSkill };
  }

  function run(home: string, plugin: string, fn: 'installAntigravityCliHooks' | 'uninstallAntigravityCliHooks') {
    const script = `import { ${fn} } from '${join(process.cwd(), 'src/services/integrations/AntigravityCliHooksInstaller.ts')}';\nprocess.exit(await ${fn}());`;
    return spawnSync(process.execPath, ['-e', script], {
      env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_ROOT: plugin, PATH: process.env.PATH },
      encoding: 'utf-8',
    });
  }

  // These build real symlinks, which Windows runners cannot make without Developer Mode.
  it.skipIf(process.platform === 'win32')('removes the placeholder, links MemIndex skills, leaves the owner\'s own skill, and uninstall removes only its links', () => {
    const { root, home, plugin, ownerSkill } = fakeHome();
    try {
      const install = run(home, plugin, 'installAntigravityCliHooks');
      expect(install.status).toBe(0);

      const gemini = readFileSync(join(home, '.gemini', 'GEMINI.md'), 'utf-8');
      expect(gemini).toContain('# My rules');
      expect(gemini).not.toContain('No context yet');
      const rules = readFileSync(join(home, '.agents', 'rules', 'memindex-context.md'), 'utf-8');
      expect(rules).not.toContain('No context yet');
      expect(rules).toContain('# My rule\nKeep tabs.');

      const link = join(home, '.agents', 'skills', 'mem-search');
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(readlinkSync(link)).toBe(join(plugin, 'skills', 'mem-search'));
      expect(lstatSync(join(home, '.agents', 'skills', 'pin')).isSymbolicLink()).toBe(false);
      expect(readlinkSync(join(home, '.agents', 'skills', 'handoff'))).toBe(ownerSkill);
      expect(readlinkSync(join(home, '.agents', 'skills', 'worker-request.mjs'))).toBe(join(plugin, 'skills', 'worker-request.mjs'));
      expect(JSON.parse(readFileSync(join(home, '.agents', 'skills', '.memindex-links.json'), 'utf-8')).entries).toEqual({
        'mem-search': join(plugin, 'skills', 'mem-search'),
        'worker-request.mjs': join(plugin, 'skills', 'worker-request.mjs'),
      });

      // The owner swaps one of MemIndex's links for their own; uninstall must leave it.
      const ownerSearch = join(root, 'mine', 'mem-search');
      mkdirSync(ownerSearch, { recursive: true });
      unlinkSync(link);
      symlinkSync(ownerSearch, link, 'dir');

      const uninstall = run(home, plugin, 'uninstallAntigravityCliHooks');
      expect(uninstall.status).toBe(0);
      expect(readlinkSync(link)).toBe(ownerSearch);
      expect(existsSync(join(home, '.agents', 'skills', 'worker-request.mjs'))).toBe(false);
      expect(existsSync(join(home, '.agents', 'skills', '.memindex-links.json'))).toBe(false);
      expect(readlinkSync(join(home, '.agents', 'skills', 'handoff'))).toBe(ownerSkill);
      expect(readFileSync(join(home, '.agents', 'skills', 'pin', 'SKILL.md'), 'utf-8')).toBe('the owner\'s own skill\n');
    } finally {
      removeTree(root, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('keeps a placeholder block the owner has written in', () => {
    const { root, home, plugin } = fakeHome();
    try {
      const edited = PLACEHOLDER.replace('</memindex-context>', 'Always run the tests first.\n</memindex-context>');
      writeFileSync(join(home, '.gemini', 'GEMINI.md'), `# My rules\n\n${edited}`);
      expect(run(home, plugin, 'installAntigravityCliHooks').status).toBe(0);
      expect(readFileSync(join(home, '.gemini', 'GEMINI.md'), 'utf-8')).toContain('Always run the tests first.');
    } finally {
      removeTree(root, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('keeps a placeholder whose line the owner has extended', () => {
    const { root, home, plugin } = fakeHome();
    try {
      const edited = PLACEHOLDER.replace('will appear here.*', 'will appear here.* Also: use tabs.');
      writeFileSync(join(home, '.gemini', 'GEMINI.md'), `# My rules\n\n${edited}`);
      expect(run(home, plugin, 'installAntigravityCliHooks').status).toBe(0);
      expect(readFileSync(join(home, '.gemini', 'GEMINI.md'), 'utf-8')).toContain('Also: use tabs.');
    } finally {
      removeTree(root, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('clears a lock left by a crashed run and still links', () => {
    const { root, home, plugin } = fakeHome();
    try {
      const lock = join(home, '.agents', 'skills', '.memindex-links.json.lock');
      mkdirSync(lock);
      const old = new Date(Date.now() - 120_000);
      utimesSync(lock, old, old);
      expect(run(home, plugin, 'installAntigravityCliHooks').status).toBe(0);
      expect(existsSync(lock)).toBe(false);
      expect(readlinkSync(join(home, '.agents', 'skills', 'mem-search'))).toBe(join(plugin, 'skills', 'mem-search'));
    } finally {
      removeTree(root, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('keeps every link and the manifest when the manifest cannot be read', () => {
    const { root, home, plugin } = fakeHome();
    try {
      expect(run(home, plugin, 'installAntigravityCliHooks').status).toBe(0);
      const manifest = join(home, '.agents', 'skills', '.memindex-links.json');
      writeFileSync(manifest, '{ not json');
      const uninstall = run(home, plugin, 'uninstallAntigravityCliHooks');
      expect(uninstall.status).toBe(1);
      expect(readFileSync(manifest, 'utf-8')).toBe('{ not json');
      expect(readlinkSync(join(home, '.agents', 'skills', 'mem-search'))).toBe(join(plugin, 'skills', 'mem-search'));
    } finally {
      removeTree(root, tmpdir());
    }
  });

  it.skipIf(process.platform === 'win32')('never follows a manifest name out of the skills folder', () => {
    const { root, home, plugin } = fakeHome();
    try {
      expect(run(home, plugin, 'installAntigravityCliHooks').status).toBe(0);
      const outside = join(home, 'outside-link');
      symlinkSync(join(plugin, 'skills', 'pin'), outside, 'dir');
      const manifest = join(home, '.agents', 'skills', '.memindex-links.json');
      const records = JSON.parse(readFileSync(manifest, 'utf-8'));
      records.entries['../../outside-link'] = join(plugin, 'skills', 'pin');
      writeFileSync(manifest, JSON.stringify(records));
      expect(run(home, plugin, 'uninstallAntigravityCliHooks').status).toBe(0);
      expect(readlinkSync(outside)).toBe(join(plugin, 'skills', 'pin'));
    } finally {
      removeTree(root, tmpdir());
    }
  });
});
