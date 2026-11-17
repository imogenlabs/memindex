import { describe, expect, it } from 'bun:test';
import {
  commandExists,
  resolveCodexSpawnInvocation,
  resolveWindowsCodexLink,
} from '../../src/services/integrations/CodexCliInstaller.js';

describe('Windows Codex links', () => {
  const link = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Links\\codex.exe';
  const target = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WinGet\\Packages\\OpenAI.Codex\\codex-x86_64-pc-windows-msvc.exe';
  const symlink = () => ({ isSymbolicLink: () => true });

  it.each([
    ['absolute', target],
    ['relative', '..\\Packages\\OpenAI.Codex\\codex-x86_64-pc-windows-msvc.exe'],
    ['extended-length', `\\\\?\\${target}`],
  ])('resolves an %s link target', (_kind, linkTarget) => {
    expect(resolveWindowsCodexLink(
      link,
      symlink,
      (candidate) => {
        expect(candidate).toBe(link);
        return linkTarget;
      },
      (candidate) => candidate === target,
    )).toBe(target);
  });

  it('resolves an extended-length network share target', () => {
    const shareTarget = '\\\\server\\share\\codex.exe';
    expect(resolveWindowsCodexLink(
      link,
      symlink,
      () => '\\\\?\\UNC\\server\\share\\codex.exe',
      (candidate) => candidate === shareTarget,
    )).toBe(shareTarget);
  });

  it('keeps the link when its target is missing', () => {
    expect(resolveWindowsCodexLink(link, symlink, () => target, () => false)).toBe(link);
  });

  it.each(['C:\\Tools\\codex.exe', 'C:\\Tools\\codex.cmd'])('keeps a plain candidate %s', (candidate) => {
    expect(resolveWindowsCodexLink(
      candidate,
      () => ({ isSymbolicLink: () => false }),
      () => target,
      () => true,
    )).toBe(candidate);
  });

  it.each(['stat', 'readlink', 'exists'])('keeps the link when %s throws', (operation) => {
    const fail = () => { throw new Error('UNKNOWN'); };
    expect(resolveWindowsCodexLink(
      link,
      operation === 'stat' ? fail : symlink,
      operation === 'readlink' ? fail : () => target,
      operation === 'exists' ? fail : () => true,
    )).toBe(link);
  });

  it('passes the resolved executable directly to the Windows spawn invocation', () => {
    const invocation = resolveCodexSpawnInvocation(
      ['app-server'],
      'win32',
      () => resolveWindowsCodexLink(link, symlink, () => target, () => true),
    );
    expect(invocation.command).toBe(target);
    expect(invocation.args).toEqual(['app-server']);
    expect('shell' in invocation.options).toBe(false);
  });

  it.skipIf(process.platform !== 'win32')('recognizes an existing resolved target as an installed command', () => {
    const resolved = resolveWindowsCodexLink(link, symlink, () => process.execPath);
    expect(resolved).toBe(process.execPath);
    expect(commandExists(resolved)).toBe(true);
  });
});
