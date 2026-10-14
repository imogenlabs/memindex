import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

function readSource(...parts: string[]): string {
  return readFileSync(join(import.meta.dir, '..', '..', ...parts), 'utf-8');
}

function expectWindowsHideNear(source: string, pattern: RegExp): void {
  expect(source).toMatch(pattern);
}

describe('windowsHide regression coverage (#2900)', () => {
  it('keeps windowsHide on the remaining live spawn sites', () => {
    expectWindowsHideNear(
      readSource('src', 'utils', 'git-run.ts'),
      // Async since AMEM-5: the timeout is a timer that kills git.
      /spawn\('git',\s*\['-C',\s*cwd,\s*\.\.\.args\],\s*\{[\s\S]*?windowsHide:\s*true[\s\S]*?setTimeout\([\s\S]*?child\.kill\([\s\S]*?timeoutMs/s
    );
    expectWindowsHideNear(
      readSource('src', 'utils', 'git-run.ts'),
      // The blocking variant (hook processes only) keeps a hard 5 s cap.
      /spawnSync\('git',\s*\['-C',\s*cwd,\s*\.\.\.args\],\s*\{[\s\S]*?timeout:\s*Math\.min\(timeoutMs,\s*MAX_SYNC_GIT_TIMEOUT_MS\),[\s\S]*?windowsHide:\s*true/s
    );
    expectWindowsHideNear(
      readSource('src', 'services', 'worker-service.ts'),
      /spawn\(process\.execPath,\s*\[serverScript,\s*command,\s*\.\.\.extraArgs\],\s*\{[\s\S]*?stdio:\s*'inherit',[\s\S]*?windowsHide:\s*true/s
    );
    expectWindowsHideNear(
      readSource('src', 'server', 'runtime', 'ServerService.ts'),
      /spawn\(process\.execPath,\s*\[scriptPath,\s*'--daemon'\],\s*\{[\s\S]*?stdio:\s*'ignore',[\s\S]*?windowsHide:\s*true/s
    );
  });
});
