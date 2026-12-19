import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  LAUNCHER_BEGIN, LAUNCHER_END, launcherBlock, launcherIsOn, launcherPaths, previewScriptBody,
  runCodexLauncherCommand, switchLauncherOff, switchLauncherOn, withLauncherBlock, withoutLauncherBlock,
} from '../../src/npx-cli/commands/codex-launcher.js';
import { codexLauncherPreview } from '../../src/cli/codex-launcher-preview.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const made: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codex-launcher-'));
  made.push(dir);
  return dir;
}
afterEach(() => { while (made.length) { const dir = made.pop()!; removeTree(dir, tmpdir()); } });

const USER_RC = '# my settings\nexport FOO=1\nalias ll="ls -l"\n';

describe('codex launcher block', () => {
  it('adds one marked block and keeps every other line', () => {
    const next = withLauncherBlock(USER_RC, '/data/bin/codex-preview');
    expect(next.startsWith(USER_RC)).toBe(true);
    expect(next.split(LAUNCHER_BEGIN)).toHaveLength(2);
    expect(next.trimEnd().endsWith(LAUNCHER_END)).toBe(true);
  });

  it('is idempotent and removes back to the original file', () => {
    const once = withLauncherBlock(USER_RC, '/data/bin/codex-preview');
    expect(withLauncherBlock(once, '/data/bin/codex-preview')).toBe(once);
    expect(withoutLauncherBlock(once)).toBe(USER_RC);
  });

  it('removes only its own block from the middle of a file', () => {
    const middle = `${USER_RC}\n${launcherBlock('/x')}\nexport BAR=2\n`;
    expect(withoutLauncherBlock(middle)).toBe(`${USER_RC}export BAR=2\n`);
  });

  it('leaves a file without the block untouched', () => {
    expect(withoutLauncherBlock(USER_RC)).toBe(USER_RC);
  });
});

describe('codex launcher on and off', () => {
  function paths() {
    const home = scratch();
    return { home, paths: launcherPaths({ HOME: home, SHELL: '/bin/zsh' }, join(home, '.memindex')) };
  }

  it('writes the preview script and the zsh block, then removes the block', () => {
    const { home, paths: p } = paths();
    writeFileSync(join(home, '.zshrc'), USER_RC);
    expect(launcherIsOn(p)).toBe(false);
    switchLauncherOn(p);
    expect(launcherIsOn(p)).toBe(true);
    expect(statSync(p.previewScript).mode & 0o111).not.toBe(0);
    expect(readFileSync(p.previewScript, 'utf8')).toContain('codex-preview');
    expect(switchLauncherOff(p)).toBe(true);
    expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe(USER_RC);
    expect(switchLauncherOff(p)).toBe(false);
  });

  it('refuses fish instead of writing a file fish would not read', () => {
    const home = scratch();
    const p = launcherPaths({ HOME: home, SHELL: '/usr/local/bin/fish' }, join(home, '.memindex'));
    expect(runCodexLauncherCommand('on', p)).toBe(1);
    expect(existsSync(p.previewScript)).toBe(false);
  });

  it('rejects an unknown action', () => {
    const { paths: p } = paths();
    expect(runCodexLauncherCommand('maybe', p)).toBe(1);
  });
});

describe('codex launcher shell function', () => {
  // Runs the real block in bash and zsh with a fake codex and a fake preview.
  function run(shell: string, args: string[], preview: string): string {
    const dir = scratch();
    const previewPath = join(dir, 'preview');
    writeFileSync(previewPath, `#!/bin/sh\n${preview}\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'codex'), '#!/bin/sh\necho "codex ran with: $*"\n', { mode: 0o755 });
    const script = `${launcherBlock(previewPath)}\ncodex ${args.map(a => `'${a}'`).join(' ')}\n`;
    const result = spawnSync(shell, ['-c', script], { env: { PATH: `${dir}:/usr/bin:/bin` }, encoding: 'utf8' });
    return result.stdout;
  }

  for (const shell of ['/bin/bash', '/bin/zsh'].filter(existsSync)) {
    it(`${shell}: plain codex prints the list, then runs codex`, () => {
      expect(run(shell, [], 'echo LIST')).toBe('LIST\ncodex ran with: \n');
    });
    it(`${shell}: codex with options still prints the list and passes them on`, () => {
      expect(run(shell, ['--model', 'x y'], 'echo LIST')).toBe('LIST\ncodex ran with: --model x y\n');
    });
    it(`${shell}: subcommands, help and version skip the list`, () => {
      for (const args of [['exec', 'hi'], ['resume'], ['--version'], ['-h']]) {
        expect(run(shell, args, 'echo LIST')).toBe(`codex ran with: ${args.join(' ')}\n`);
      }
    });
    it(`${shell}: a failing preview never stops codex`, () => {
      expect(run(shell, [], 'exit 3')).toBe('codex ran with: \n');
    });
  }

  it('the preview script finds MemIndex the same way the hooks do and stays quiet', () => {
    const body = previewScriptBody();
    expect(body.startsWith('#!/bin/sh\n')).toBe(true);
    expect(body).toContain('hook-runner.cjs');
    expect(body).toContain('2>/dev/null');
    // A hook payload is piped in, so the runner never waits on the keyboard.
    expect(body).toContain("printf '{}' | ");
  });
});

describe('codexLauncherPreview', () => {
  it('prints the short list Codex would show', async () => {
    expect(await codexLauncherPreview('/x', async () => ({ systemMessage: 'MemIndex · x · newest notes' }))).toBe('MemIndex · x · newest notes\n\n');
  });

  it('prints nothing when MemIndex is slower than the budget', async () => {
    const started = Date.now();
    const out = await codexLauncherPreview('/x', () => new Promise(resolve => setTimeout(() => resolve({ systemMessage: 'late' }), 500)), 50);
    expect(out).toBe('');
    expect(Date.now() - started).toBeLessThan(400);
  });

  it('prints nothing when MemIndex fails', async () => {
    expect(await codexLauncherPreview('/x', async () => { throw new Error('down'); })).toBe('');
    expect(await codexLauncherPreview('/x', async () => ({}))).toBe('');
  });
});
