import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { IS_WINDOWS, writeJsonFileAtomic } from '../src/npx-cli/utils/paths.js';

describe('writeJsonFileAtomic', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'memindex-atomic-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('writes JSON to the destination path with a trailing newline', () => {
    const target = join(tempDir, 'config.json');
    writeJsonFileAtomic(target, { foo: 'bar', n: 1 });
    const raw = readFileSync(target, 'utf-8');
    expect(raw).toBe('{\n  "foo": "bar",\n  "n": 1\n}\n');
  });

  it('replaces existing content without leaving a temp file behind', () => {
    const target = join(tempDir, 'config.json');
    writeJsonFileAtomic(target, { v: 1 });
    writeJsonFileAtomic(target, { v: 2 });
    expect(JSON.parse(readFileSync(target, 'utf-8'))).toEqual({ v: 2 });

    const leftovers = readdirSync(tempDir).filter(name => name.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('creates parent directories when they do not exist', () => {
    const target = join(tempDir, 'nested', 'deeper', 'config.json');
    writeJsonFileAtomic(target, { ok: true });
    expect(JSON.parse(readFileSync(target, 'utf-8'))).toEqual({ ok: true });
  });

  it('preserves the destination file mode when the file already exists', () => {
    const target = join(tempDir, 'restricted.json');
    writeFileSync(target, '{}', { mode: 0o600 });
    chmodSync(target, 0o600);

    writeJsonFileAtomic(target, { secret: true });

    const mode = statSync(target).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('can tighten an existing destination mode before writing secrets', () => {
    if (IS_WINDOWS) return;
    const target = join(tempDir, 'previously-public.json');
    writeFileSync(target, '{}', { mode: 0o644 });
    chmodSync(target, 0o644);

    writeJsonFileAtomic(target, { secret: true }, { mode: 0o600 });

    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(target, 'utf-8'))).toEqual({ secret: true });
  });

  it('writes the temp file in the same directory as the destination', () => {
    const otherDir = mkdtempSync(join(tmpdir(), 'memindex-atomic-other-'));
    try {
      const target = join(tempDir, 'config.json');
      writeJsonFileAtomic(target, { ok: true });

      const otherLeftovers = readdirSync(otherDir).filter(name => name.includes('config.json'));
      expect(otherLeftovers).toEqual([]);
      const tempDirLeftovers = readdirSync(tempDir).filter(name => name.endsWith('.tmp'));
      expect(tempDirLeftovers).toEqual([]);
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('throws on serialization failure without creating a temp file', () => {
    const target = join(tempDir, 'config.json');
    const circular: any = { a: 1 };
    circular.self = circular;

    expect(() => writeJsonFileAtomic(target, circular)).toThrow();

    const leftovers = readdirSync(tempDir).filter(name => name.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('writes through a symlinked destination instead of replacing the link', () => {
    if (IS_WINDOWS) {
      return;
    }
    const realDir = mkdtempSync(join(tmpdir(), 'memindex-real-'));
    try {
      const realTarget = join(realDir, 'real-config.json');
      writeFileSync(realTarget, '{"v":0}');
      const linkPath = join(tempDir, 'config.json');
      symlinkSync(realTarget, linkPath);

      writeJsonFileAtomic(linkPath, { v: 42 });

      expect(JSON.parse(readFileSync(realTarget, 'utf-8'))).toEqual({ v: 42 });
      expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
      expect(realpathSync(linkPath)).toBe(realpathSync(realTarget));
      const realDirLeftovers = readdirSync(realDir).filter(name => name.endsWith('.tmp'));
      expect(realDirLeftovers).toEqual([]);
      const tempDirLeftovers = readdirSync(tempDir).filter(name => name.endsWith('.tmp'));
      expect(tempDirLeftovers).toEqual([]);
    } finally {
      rmSync(realDir, { recursive: true, force: true });
    }
  });

  it('writes through a dangling symlink destination instead of replacing the link', () => {
    if (IS_WINDOWS) {
      return;
    }

    const linkTarget = join('dotfiles', 'settings.json');
    const realTarget = join(tempDir, linkTarget);
    const linkPath = join(tempDir, 'settings.json');
    symlinkSync(linkTarget, linkPath);

    writeJsonFileAtomic(linkPath, { env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } });

    expect(JSON.parse(readFileSync(realTarget, 'utf-8'))).toEqual({
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
    });
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(realpathSync(linkPath)).toBe(realpathSync(realTarget));
    const tempDirLeftovers = readdirSync(tempDir).filter(name => name.endsWith('.tmp'));
    expect(tempDirLeftovers).toEqual([]);
    const realDirLeftovers = readdirSync(join(tempDir, 'dotfiles')).filter(name => name.endsWith('.tmp'));
    expect(realDirLeftovers).toEqual([]);
  });

  it('cleans up the temp file when the rename step fails', () => {
    const target = join(tempDir, 'config.json');
    mkdirSync(target);

    expect(() => writeJsonFileAtomic(target, { v: 1 })).toThrow();

    const leftovers = readdirSync(tempDir).filter(name => name.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
    expect(statSync(target).isDirectory()).toBe(true);
  });

  it('preserves every link in a dangling symlink chain', () => {
    if (IS_WINDOWS) return;
    const first = join(tempDir, 'settings.json');
    const second = join(tempDir, 'alias.json');
    const target = join(tempDir, 'dotfiles', 'settings.json');
    symlinkSync('alias.json', first);
    symlinkSync('dotfiles/settings.json', second);

    writeJsonFileAtomic(first, { owned: true });

    expect(lstatSync(first).isSymbolicLink()).toBe(true);
    expect(lstatSync(second).isSymbolicLink()).toBe(true);
    expect(readlinkSync(first)).toBe('alias.json');
    expect(readlinkSync(second)).toBe('dotfiles/settings.json');
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ owned: true });
    expect(realpathSync(first)).toBe(realpathSync(target));
    expect(readdirSync(join(tempDir, 'dotfiles'))).toEqual(['settings.json']);
  });

  it('resolves a dangling relative link against the physical parent of a symlinked directory', () => {
    if (IS_WINDOWS) return;
    // project/config -> dotfiles/config, and dotfiles/config/settings.json -> ../shared.json
    // (dangling). The link lives in dotfiles/config, so ../shared.json means
    // dotfiles/shared.json, never project/shared.json.
    mkdirSync(join(tempDir, 'dotfiles', 'config'), { recursive: true });
    mkdirSync(join(tempDir, 'project'), { recursive: true });
    symlinkSync(join(tempDir, 'dotfiles', 'config'), join(tempDir, 'project', 'config'));
    symlinkSync('../shared.json', join(tempDir, 'dotfiles', 'config', 'settings.json'));

    writeJsonFileAtomic(join(tempDir, 'project', 'config', 'settings.json'), { owned: true });

    expect(JSON.parse(readFileSync(join(tempDir, 'dotfiles', 'shared.json'), 'utf8'))).toEqual({ owned: true });
    expect(readdirSync(join(tempDir, 'project'))).toEqual(['config']);
    expect(lstatSync(join(tempDir, 'dotfiles', 'config', 'settings.json')).isSymbolicLink()).toBe(true);
  });

  it('rejects a symlink loop without replacing either link', () => {
    if (IS_WINDOWS) return;
    const first = join(tempDir, 'first');
    const second = join(tempDir, 'second');
    symlinkSync('second', first);
    symlinkSync('first', second);

    expect(() => writeJsonFileAtomic(first, { owned: true })).toThrow();

    expect(lstatSync(first).isSymbolicLink()).toBe(true);
    expect(lstatSync(second).isSymbolicLink()).toBe(true);
    expect(readlinkSync(first)).toBe('second');
    expect(readlinkSync(second)).toBe('first');
    expect(readdirSync(tempDir).sort()).toEqual(['first', 'second']);
  });
});
