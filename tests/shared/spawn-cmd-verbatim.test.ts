import { describe, it, expect } from 'bun:test';
import { buildSpawnSyncInvocation } from '../../src/shared/spawn.js';

describe('buildSpawnSyncInvocation Windows cmd.exe verbatim contract', () => {
  it('outer-wraps the pre-quoted cmd.exe payload and marks it verbatim', () => {
    const invocation = buildSpawnSyncInvocation(
      'C:\\Users\\tester\\AppData\\Local\\Programs\\nodejs\\codex.cmd',
      ['--version'],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
      'win32',
    );

    expect(invocation.command.toLowerCase().endsWith('cmd.exe')).toBe(true);
    expect(invocation.args).toEqual([
      '/d',
      '/s',
      '/c',
      '""C:\\Users\\tester\\AppData\\Local\\Programs\\nodejs\\codex.cmd" "--version""',
    ]);
    expect(invocation.options.windowsVerbatimArguments).toBe(true);
  });

  it('does NOT force verbatim args for directly-spawned native executables', () => {
    const invocation = buildSpawnSyncInvocation(
      'C:\\Tools\\codex.exe',
      ['run', 'C:\\Path With Spaces'],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
      'win32',
    );

    expect(invocation.command).toBe('C:\\Tools\\codex.exe');
    expect(invocation.args).toEqual(['run', 'C:\\Path With Spaces']);
    expect(invocation.options.windowsVerbatimArguments).not.toBe(true);
  });
});
