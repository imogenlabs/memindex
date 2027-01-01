import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '../../integrations/codex-hooks');

/** The same fingerprint Codex stores with an approval: every name, size and byte in the plugin folder. */
function codexFingerprint(folder: string): string {
  const hash = createHash('sha256').update('codex-plugin-bundle-v1');
  const size = (value: number) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(BigInt(value));
    return bytes;
  };
  const visit = (relative: string, isFolder: boolean) => {
    hash.update(size(Buffer.byteLength(relative))).update(relative);
    const full = join(folder, relative);
    if (isFolder) {
      hash.update('directory');
      const entries = readdirSync(full, { withFileTypes: true }).sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
      for (const entry of entries) visit(relative ? `${relative}/${entry.name}` : entry.name, entry.isDirectory());
    } else {
      const content = readFileSync(full);
      hash.update('file').update(size(content.length)).update(content);
    }
  };
  visit('', true);
  return `sha256:${hash.digest('hex')}`;
}

describe('the Codex hooks plugin', () => {
  // Codex drops its approval when anything in this folder changes, and records nothing until the user
  // approves again. If this test fails, every Codex user is about to be asked: change the folder only
  // when the hooks really must change, then raise the version in its plugin.json and update both values.
  test('is byte for byte what users already approved', () => {
    expect(codexFingerprint(root)).toBe('sha256:9d85fc81257267f37c07b2a4a9dfa6082eff66d86913cb7a5ed7fb2700db2c76');
    expect(JSON.parse(readFileSync(join(root, '.codex-plugin/plugin.json'), 'utf8')).version).toBe('1.0.0');
  });

  test('is the only MemIndex plugin with Codex hooks, so none runs twice', () => {
    const main = join(import.meta.dir, '../../plugin');
    const manifest = JSON.parse(readFileSync(join(main, '.codex-plugin/plugin.json'), 'utf8'));
    // Named on purpose: with no "hooks" entry Codex falls back to hooks/hooks.json, which is Claude Code's.
    expect(manifest.hooks).toBe('./hooks/codex-hooks.json');
    expect(JSON.parse(readFileSync(join(main, manifest.hooks), 'utf8'))).toEqual({ hooks: {} });
  });
});
