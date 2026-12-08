import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';

const source = readFileSync(join(import.meta.dir, '../../integrations/openclaw/install.sh'), 'utf8');

function runScript(work: string, home: string, snippet: string) {
  const script = join(work, 'check.sh');
  writeFileSync(script, `${source.replace(/^main "\$@"\s*$/m, '')}\n${snippet}\n`);
  return spawnSync('bash', [script], {
    env: { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: work, TERM: 'dumb' },
    cwd: work,
    encoding: 'utf8',
    timeout: 5000,
  });
}

function configureInstallPath(home: string, configured: string) {
  mkdirSync(join(home, '.openclaw'), { recursive: true });
  writeFileSync(
    join(home, '.openclaw/openclaw.json'),
    JSON.stringify({ plugins: { installs: { memindex: { installPath: configured } } } }),
  );
}

describe.skipIf(process.platform === 'win32')('OpenClaw installer fails closed on unreadable folders', () => {
  it.skipIf(typeof process.getuid === 'function' && process.getuid() === 0)(
    'does not treat an unreadable non-empty folder as replaceable',
    () => {
      const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-unreadable-'));
      const home = join(work, 'home');
      const configured = join(work, 'private/memindex');
      const fallback = join(home, '.openclaw/extensions/memindex');
      try {
        mkdirSync(configured, { recursive: true });
        writeFileSync(join(configured, 'keep.txt'), 'user-owned data');
        configureInstallPath(home, configured);

        chmodSync(configured, 0o000);

        const direct = runScript(work, home, `is_replaceable_memindex_plugin_dir ${JSON.stringify(configured)}`);
        expect(direct.status).toBe(1);

        const resolved = runScript(work, home, 'resolve_replaceable_extension_dir');
        expect(resolved.status).toBe(0);
        expect(resolved.stdout.trim()).toBe(fallback);
        expect(resolved.stderr).toContain('untouched');

        // If the default destination is also unreadable, refuse to replace it too.
        mkdirSync(fallback, { recursive: true });
        writeFileSync(join(fallback, 'keep.txt'), 'fallback-owned data');
        chmodSync(fallback, 0o000);

        const refused = runScript(work, home, 'resolve_replaceable_extension_dir');
        expect(refused.status).toBe(1);
        expect(refused.stdout).toBe('');
        expect(refused.stderr).toContain('not a MemIndex plugin install');

        chmodSync(configured, 0o700);
        chmodSync(fallback, 0o700);
        expect(readFileSync(join(configured, 'keep.txt'), 'utf8')).toBe('user-owned data');
        expect(readFileSync(join(fallback, 'keep.txt'), 'utf8')).toBe('fallback-owned data');
      } finally {
        try { chmodSync(configured, 0o700); } catch {}
        try { chmodSync(fallback, 0o700); } catch {}
        removeTree(work, dirname(work));
      }
    },
  );

  it('fails closed when ls -A returns a non-zero exit status', () => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-ls-fail-'));
    const home = join(work, 'home');
    const configured = join(work, 'io-error/memindex');
    try {
      mkdirSync(configured, { recursive: true });
      writeFileSync(join(configured, 'keep.txt'), 'user-owned data');
      mkdirSync(home, { recursive: true });

      const result = runScript(
        work,
        home,
        `ls() { return 1; }\nis_replaceable_memindex_plugin_dir ${JSON.stringify(configured)}`,
      );
      expect(result.status).toBe(1);
    } finally {
      removeTree(work, dirname(work));
    }
  });

  it('still treats an empty readable folder as replaceable', () => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-empty-'));
    const home = join(work, 'home');
    const configured = join(work, 'extensions/memindex');
    try {
      mkdirSync(configured, { recursive: true });
      configureInstallPath(home, configured);

      const direct = runScript(work, home, `is_replaceable_memindex_plugin_dir ${JSON.stringify(configured)}`);
      expect(direct.status).toBe(0);

      const resolved = runScript(work, home, 'resolve_replaceable_extension_dir');
      expect(resolved.status).toBe(0);
      expect(resolved.stdout.trim()).toBe(configured);
    } finally {
      removeTree(work, dirname(work));
    }
  });
});
