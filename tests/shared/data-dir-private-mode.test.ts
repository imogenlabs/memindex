import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as paths from '../../src/shared/paths.js';
import { HookSpool } from '../../src/shared/hook-spool.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, tmpdir()); });
function scratch() { const root = mkdtempSync(join(tmpdir(), 'memindex-private-')); roots.push(root); return root; }
const mode = (path: string) => statSync(path).mode & 0o777;

describe.skipIf(process.platform === 'win32')('private memory directories', () => {
  test('creates and tightens owner-only data directories', () => {
    const ensurePrivateDir = (paths as unknown as { ensurePrivateDir: (path: string) => void }).ensurePrivateDir;
    expect(ensurePrivateDir).toBeFunction();
    const target = join(scratch(), 'data');
    ensurePrivateDir(target);
    expect(mode(target)).toBe(0o700);
    chmodSync(target, 0o755);
    ensurePrivateDir(target);
    expect(mode(target)).toBe(0o700);
  });
  test('keeps spool directories private even when they already exist', () => {
    const directory = join(scratch(), 'spool');
    mkdirSync(directory, { mode: 0o755 });
    chmodSync(directory, 0o755);
    const entry = new HookSpool(directory).enqueue('observation', {
      contentSessionId: 'fixture-session', platformSource: 'codex', toolName: 'Read',
      toolInput: { file_path: '/tmp/fixture' }, toolResponse: 'captured content', cwd: '/tmp',
    });
    expect(mode(entry)).toBe(0o600);
    expect(mode(directory)).toBe(0o700);
  });
});
