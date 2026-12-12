import { describe, it, expect } from 'bun:test';
import { spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';

const PROJECT_ROOT = join(import.meta.dir, '../..');
const INSTALL_SCRIPT = join(PROJECT_ROOT, 'integrations/openclaw/install.sh');
const { OLD_NAMES } = require('../../scripts/old-name-allowlist.cjs') as { OLD_NAMES: RegExp };
const FORBIDDEN = [new RegExp(OLD_NAMES.source, 'i')];

const MARKETPLACE_MANIFESTS = [
  '.claude-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
  '.cursor-plugin/marketplace.json',
];

describe('openclaw installer names only MemIndex', () => {
  for (const relPath of ['integrations/openclaw/install.sh', 'integrations/openclaw/test-install.sh', 'integrations/openclaw/SKILL.md']) {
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

      for (const tool of ['git', 'curl', 'wget', 'bun', 'node', 'npm', 'npx', 'uv', 'openclaw', 'jq', 'python3']) {
        const stub = join(fakeBin, tool);
        writeFileSync(stub, `#!/bin/sh\necho "${tool} $*" >> "${calls}"\nexit 1\n`);
        chmodSync(stub, 0o755);
      }

      const script = join(work, 'install.sh');
      const source = readFileSync(INSTALL_SCRIPT, 'utf-8');
      const emptied = source.replace(/^readonly MEMINDEX_RELEASE_SOURCE=.*$/m, 'readonly MEMINDEX_RELEASE_SOURCE=""');
      expect(emptied).toContain('readonly MEMINDEX_RELEASE_SOURCE=""');
      writeFileSync(script, emptied);

      const bash = Bun.which('bash') ?? '/bin/bash';
      const result = spawnSync(bash, [script], {
        cwd: work,
        env: { PATH: `${fakeBin}:/usr/bin:/bin`, HOME: home, TMPDIR: work, TERM: 'dumb' },
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf-8',
        timeout: 20_000,
      });

      console.log(`integrations/openclaw/install.sh printed:\n${result.stdout}${result.stderr}`);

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

function fakeRegistry(work: string, { tamper = false, layout = 'integrations/openclaw' } = {}): string {
  const version = '9.9.9';
  const pkg = join(work, 'pkgsrc', 'package');
  for (const dir of [`${layout}/dist`, 'plugin/scripts']) mkdirSync(join(pkg, dir), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'memindex', version }));
  writeFileSync(join(pkg, layout, 'dist/index.js'), 'export default {};\n');
  writeFileSync(join(pkg, layout, 'openclaw.plugin.json'), JSON.stringify({ id: 'memindex' }));
  writeFileSync(join(pkg, 'plugin/scripts/worker-service.cjs'), '// worker\n');

  const source = join(work, 'registry', 'memindex');
  mkdirSync(join(source, '-'), { recursive: true });
  const tarball = join(source, '-', `memindex-${version}.tgz`);
  const packed = spawnSync('tar', ['-czf', tarball, '-C', join(work, 'pkgsrc'), 'package']);
  expect(packed.status).toBe(0);

  let digest = createHash('sha512').update(readFileSync(tarball)).digest('base64');
  if (tamper) digest = createHash('sha512').update('something else').digest('base64');
  writeFileSync(join(source, 'latest'), JSON.stringify({
    name: 'memindex',
    version,
    dist: { tarball: `file://${tarball}`, integrity: `sha512-${digest}` },
  }));
  return `file://${source}`;
}

function runInstallerSteps(work: string, source: string, steps: string) {
  const home = join(work, 'home');
  mkdirSync(home, { recursive: true });
  const script = join(work, 'steps.sh');
  const installer = readFileSync(INSTALL_SCRIPT, 'utf-8')
    .replace(/^readonly MEMINDEX_RELEASE_SOURCE=.*$/m, `readonly MEMINDEX_RELEASE_SOURCE="${source}"`)
    .replace(/^main "\$@"\s*$/m, '');
  writeFileSync(script, `${installer}\n${steps}\n`);
  const bash = Bun.which('bash') ?? '/bin/bash';
  const result = spawnSync(bash, [script], {
    cwd: work,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TMPDIR: work, TERM: 'dumb' },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf-8',
    timeout: 30_000,
  });
  console.log(`installer steps printed:\n${result.stdout}${result.stderr}`);
  return { ...result, home };
}

describe.skipIf(process.platform === 'win32')('openclaw installer downloads the published release', () => {
  it.each(['openclaw', 'integrations/openclaw'])('unpacks a verified release with the %s layout', layout => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-release-'));
    try {
      const out = join(work, 'out');
      mkdirSync(out);
      const result = runInstallerSteps(work, fakeRegistry(work, { layout }), `resolve_release\nfetch_release "${out}"`);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Checksum verified for MemIndex 9.9.9');
      expect(existsSync(join(out, 'release/package', layout, 'dist/index.js'))).toBe(true);
      expect(existsSync(join(out, 'release/package/plugin/scripts/worker-service.cjs'))).toBe(true);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it.each(['openclaw', 'integrations/openclaw'])('installs the plugin from the %s release layout', layout => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-install-'));
    try {
      const result = runInstallerSteps(work, fakeRegistry(work, { layout }), `
BUN_PATH=/usr/bin/true
run_openclaw() {
  if [[ "$1 $2" == "plugins install" ]]; then
    mkdir -p "$MEMINDEX_EXTENSION_DIR"
    cp -R "$3/." "$MEMINDEX_EXTENSION_DIR/"
  fi
}
resolve_release
install_plugin`);
      expect(result.status).toBe(0);
      const installed = join(result.home, '.openclaw/extensions/memindex');
      expect(readFileSync(join(installed, 'dist/index.js'), 'utf8')).toBe('export default {};\n');
      expect(JSON.parse(readFileSync(join(installed, 'openclaw.plugin.json'), 'utf8'))).toEqual({ id: 'memindex' });
      expect(JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).version).toBe('9.9.9');
      expect(readFileSync(join(installed, 'plugin/scripts/worker-service.cjs'), 'utf8')).toBe('// worker\n');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('refuses a download that does not match and leaves the installed plugin alone', () => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-release-'));
    try {
      const existing = join(work, 'home', '.openclaw', 'extensions', 'memindex');
      mkdirSync(existing, { recursive: true });
      writeFileSync(join(existing, 'keep.txt'), 'installed before');

      const result = runInstallerSteps(work, fakeRegistry(work, { tamper: true }), 'resolve_release\ninstall_plugin');
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('does not match its published checksum');
      expect(result.stderr).toContain('Nothing was installed');
      expect(readFileSync(join(existing, 'keep.txt'), 'utf-8')).toBe('installed before');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('refuses a tarball that is not on the release source', () => {
    const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-release-'));
    try {
      const source = fakeRegistry(work);
      const latest = join(work, 'registry', 'memindex', 'latest');
      const doc = JSON.parse(readFileSync(latest, 'utf-8'));
      doc.dist.tarball = 'https://example.com/memindex-9.9.9.tgz';
      writeFileSync(latest, JSON.stringify(doc));

      const result = runInstallerSteps(work, source, 'resolve_release');
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('download is not on the release source');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe('memindex-cowork is MemIndex-only', () => {
  for (const relPath of MARKETPLACE_MANIFESTS) {
    it(`${relPath} offers the Cowork plugin from this repository`, () => {
      const manifest = JSON.parse(readFileSync(join(PROJECT_ROOT, relPath), 'utf-8'));
      const entries = manifest.plugins.filter((plugin: { name: string }) => plugin.name === 'memindex-cowork');
      expect(entries).toHaveLength(1);
      const source = typeof entries[0].source === 'string' ? entries[0].source : entries[0].source.path;
      expect(source.replace(/^\.\//, '')).toBe('integrations/cowork');
      expect(existsSync(join(PROJECT_ROOT, source, '.claude-plugin', 'plugin.json'))).toBe(true);
    });
  }

  const coworkRoot = join(PROJECT_ROOT, 'integrations/cowork');
  const shippedFiles = readdirSync(coworkRoot, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath ?? entry.path, entry.name))
    .filter(file => !file.slice(coworkRoot.length + 1).split(/[\\/]/).some(part => part === 'test' || part === 'tests'))
    .filter(file => /\.(?:mjs|json|md|py)$/i.test(file));

  for (const file of shippedFiles) {
    it(`${file.slice(PROJECT_ROOT.length + 1)} contains only MemIndex service references`, () => {
      const text = readFileSync(file, 'utf-8');
      expect(text).not.toMatch(/\/api\/hooks/i);
      for (const pattern of FORBIDDEN) expect(text).not.toMatch(pattern);
    });
  }
});

describe.skipIf(process.platform === 'win32')('openclaw installer viewer authorization', () => {
  for (const state of ['valid', 'missing', 'invalid', 'permissive'] as const) {
    it(`prints a usable viewer link only with a valid private worker secret (${state})`, () => {
      const work = mkdtempSync(join(tmpdir(), 'memindex-openclaw-viewer-'));
      try {
        const dataDir = join(work, 'home', '.memindex');
        const secretFile = join(dataDir, 'worker-secret');
        const secret = 'a'.repeat(64);
        mkdirSync(dataDir, { recursive: true });
        if (state !== 'missing') {
          writeFileSync(secretFile, state === 'invalid' ? 'invalid' : secret, { mode: state === 'permissive' ? 0o644 : 0o600 });
        }
        const result = runInstallerSteps(work, 'https://registry.npmjs.org/memindex', 'AI_PROVIDER=claude\nprint_completion_summary');
        expect(result.status).toBe(0);
        const port = 38700 + ((process.getuid?.() ?? 77) % 100);
        const link = result.stdout.match(new RegExp(`http://localhost:${port}[^\\s]*`))?.[0];
        if (state === 'valid') {
          expect(link).toBe(`http://localhost:${port}/#worker-secret=${secret}`);
          expect(readFileSync(secretFile, 'utf8')).toBe(secret);
        } else {
          expect(link).toBeUndefined();
          expect(result.stdout + result.stderr).toContain('re-run this installer');
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    });
  }
});
