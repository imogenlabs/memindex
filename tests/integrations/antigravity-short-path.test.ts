import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import * as installer from '../../src/services/integrations/AntigravityCliHooksInstaller.js';

describe('Antigravity Windows 8.3 short-path lookup', () => {
  it('passes the path through MEMINDEX_ANTIGRAVITY_PATH to PowerShell without interpolating it into command text', () => {
    const windowsShortPath = (installer as Record<string, unknown>).windowsShortPath as
      | ((filePath: string, run?: (cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => string) => string | null)
      | undefined;
    expect(typeof windowsShortPath).toBe('function');

    const calls: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
    const target = 'C:\\Users\\with space %CD%\\bun.exe';
    const result = windowsShortPath!(target, (cmd, args, opts) => {
      calls.push({ cmd, args, env: opts.env });
      return 'C:\\Users\\WITHSP~1\\bun.exe\r\n';
    });

    expect(result).toBe('C:\\Users\\WITHSP~1\\bun.exe');
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd.toLowerCase()).toContain('powershell.exe');
    expect(calls[0].env.MEMINDEX_ANTIGRAVITY_PATH).toBe(target);
    expect(calls[0].args.join(' ')).not.toContain('%CD%');
    expect(calls[0].args.join(' ')).toContain('$env:MEMINDEX_ANTIGRAVITY_PATH');
  });

  it.skipIf(process.platform !== 'win32')('does not let cmd.exe expand a %VAR% inside the path on Windows', () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-short-'));
    try {
      const dir = join(root, 'with space %CD%');
      mkdirSync(dir);
      const file = join(dir, 'bun.exe');
      writeFileSync(file, '');
      const expected = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-Command', '(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:P).ShortPath'],
        { encoding: 'utf-8', env: { ...process.env, P: file } },
      ).stdout.trim();
      expect(installer.toSpaceFreePath(file).toLowerCase()).toBe((expected.includes(' ') ? file : expected).toLowerCase());
    } finally {
      removeTree(root, tmpdir());
    }
  });
});
