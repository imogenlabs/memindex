import { describe, it, expect } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/**
 * openclaw/install.sh is what someone runs to put MemIndex on an OpenClaw
 * gateway. It must never fetch or name the original project, and while MemIndex
 * has no public release (MEMINDEX_RELEASE_SOURCE is empty) it must stop before
 * it changes anything on the machine.
 */

const PROJECT_ROOT = join(import.meta.dir, '../..');
const INSTALL_SCRIPT = join(PROJECT_ROOT, 'openclaw/install.sh');
const FORBIDDEN = [/thedotmack/i, /claude-mem\.git/i, /cmem\.ai/i];

const MARKETPLACE_MANIFESTS = [
  '.claude-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
  '.cursor-plugin/marketplace.json',
];

describe('openclaw installer names only MemIndex', () => {
  for (const relPath of ['openclaw/install.sh', 'openclaw/test-install.sh', 'openclaw/SKILL.md']) {
    it(`${relPath} never names or fetches the original project`, () => {
      const text = readFileSync(join(PROJECT_ROOT, relPath), 'utf-8');
      for (const pattern of FORBIDDEN) {
        expect(text).not.toMatch(pattern);
      }
    });
  }

  it('declares the release source in one variable near the top', () => {
    const lines = readFileSync(INSTALL_SCRIPT, 'utf-8').split('\n');
    const declarations = lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => /^\s*(readonly\s+)?MEMINDEX_RELEASE_SOURCE=/.test(line));
    expect(declarations).toHaveLength(1);
    expect(declarations[0].index).toBeLessThan(30);
  });
});

describe.skipIf(process.platform === 'win32')('openclaw installer with no release source', () => {
  it('exits before writing anything and says where to get MemIndex', () => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-installer-'));
    try {
      const home = join(work, 'home');
      const fakeBin = join(work, 'bin');
      const calls = join(work, 'calls.log');
      mkdirSync(home);
      mkdirSync(fakeBin);

      // Every tool the installer could reach for records the call and fails,
      // so a fetch, build or worker start before the gate shows up here.
      for (const tool of ['git', 'curl', 'wget', 'bun', 'node', 'npm', 'npx', 'uv', 'openclaw', 'jq', 'python3']) {
        const stub = join(fakeBin, tool);
        writeFileSync(stub, `#!/bin/sh\necho "${tool} $*" >> "${calls}"\nexit 1\n`);
        chmodSync(stub, 0o755);
      }

      // Test the gate itself even after a release source is filled in.
      const script = join(work, 'install.sh');
      const source = readFileSync(INSTALL_SCRIPT, 'utf-8');
      const emptied = source.replace(/^readonly MEMINDEX_RELEASE_SOURCE=.*$/m, 'readonly MEMINDEX_RELEASE_SOURCE=""');
      expect(emptied).toContain('readonly MEMINDEX_RELEASE_SOURCE=""');
      writeFileSync(script, emptied);

      const bash = existsSync('/bin/bash') ? '/bin/bash' : 'bash';
      // No flags and no terminal: the `curl | bash` path.
      const result = spawnSync(bash, [script], {
        cwd: work,
        env: { PATH: `${fakeBin}:/usr/bin:/bin`, HOME: home, TERM: 'dumb' },
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf-8',
        timeout: 20_000,
      });

      console.log(`openclaw/install.sh printed:\n${result.stdout}${result.stderr}`);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('MemIndex is not released yet');
      expect(result.stdout).toContain('Nothing on this computer was changed.');
      expect(result.stdout).toContain('Get the release at https://memindex.ai');
      expect(result.stderr).toBe('');
      expect(readdirSync(home)).toEqual([]);
      expect(existsSync(calls) ? readFileSync(calls, 'utf-8') : '').toBe('');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe('memindex-cowork is unlisted', () => {
  for (const relPath of MARKETPLACE_MANIFESTS) {
    it(`${relPath} does not offer the cowork plugin`, () => {
      const manifest = JSON.parse(readFileSync(join(PROJECT_ROOT, relPath), 'utf-8'));
      const entries = JSON.stringify(manifest.plugins ?? []);
      expect(entries).not.toContain('memindex-cowork');
      expect(entries).not.toMatch(/["/]cowork["/]/);
    });
  }
});
