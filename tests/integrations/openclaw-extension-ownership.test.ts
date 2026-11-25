import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const source = readFileSync(join(import.meta.dir, '../../integrations/openclaw/install.sh'), 'utf8');

function fixture(path: string, manifest?: unknown) {
  mkdirSync(path, { recursive: true });
  if (manifest !== undefined) writeFileSync(join(path, 'openclaw.plugin.json'), JSON.stringify(manifest));
  else writeFileSync(join(path, 'keep.txt'), 'user-owned data');
}

function resolve(work: string, configured: string, replaceable = true) {
  const home = join(work, 'home');
  mkdirSync(join(home, '.openclaw'), { recursive: true });
  writeFileSync(join(home, '.openclaw/openclaw.json'), JSON.stringify({ plugins: { installs: { memindex: { installPath: configured } } } }));
  const script = join(work, 'resolve.sh');
  // Only call the path guard; never run the installer's replacement commands.
  writeFileSync(script, source.replace(/^main "\$@"\s*$/m, '')
    + `\n${replaceable ? 'resolve_replaceable_extension_dir' : 'resolve_extension_dir'}\n`);
  return spawnSync('bash', [script], {
    env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: work, TERM: 'dumb' },
    cwd: work, encoding: 'utf8', timeout: 5000,
  });
}

describe.skipIf(process.platform === 'win32')('OpenClaw installer replaces only its own extension', () => {
  it('ignores a configured installPath that does not end in the plugin directory name', () => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-ownership-'));
    try {
      const configured = join(work, 'documents');
      fixture(configured);
      const result = resolve(work, configured, false);
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe(join(work, 'home/.openclaw/extensions/memindex'));
      expect(readFileSync(join(configured, 'keep.txt'), 'utf8')).toBe('user-owned data');
    } finally { removeTree(work, dirname(work)); }
  });

  for (const kind of ['clone', 'foreign manifest', 'invalid manifest'] as const) {
    it(`preserves a ${kind} in a configured directory ending in memindex`, () => {
      const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-ownership-'));
      try {
        const configured = join(work, 'checkout/memindex');
        fixture(configured, kind === 'foreign manifest' ? { id: 'another-plugin' } : undefined);
        if (kind === 'invalid manifest') writeFileSync(join(configured, 'openclaw.plugin.json'), '{broken');
        const result = resolve(work, configured);
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toBe(join(work, 'home/.openclaw/extensions/memindex'));
        expect(result.stderr).toContain('untouched');
      } finally { removeTree(work, dirname(work)); }
    });
  }

  for (const kind of ['owned', 'empty', 'missing'] as const) {
    it(`accepts a ${kind} extension directory`, () => {
      const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-ownership-'));
      try {
        const configured = join(work, 'extensions/memindex');
        if (kind === 'owned') fixture(configured, { id: 'memindex' });
        if (kind === 'empty') mkdirSync(configured, { recursive: true });
        const result = resolve(work, configured);
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toBe(configured);
      } finally { removeTree(work, dirname(work)); }
    });
  }

  it('refuses when the default extension directory also holds user data', () => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-ownership-'));
    try {
      const configured = join(work, 'checkout/memindex');
      const fallback = join(work, 'home/.openclaw/extensions/memindex');
      fixture(configured);
      fixture(fallback);
      const result = resolve(work, configured);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('not a MemIndex plugin install');
      expect(readFileSync(join(fallback, 'keep.txt'), 'utf8')).toBe('user-owned data');
    } finally { removeTree(work, dirname(work)); }
  });
});
