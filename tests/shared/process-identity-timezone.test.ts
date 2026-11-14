import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { captureProcessStartToken, isSameProcess, startTokenFromSpawnResult } from '../../src/shared/process-identity.js';

it('captures the same process start token under different caller timezones', () => {
  const capture = (timezone: string): string => {
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { captureProcessStartToken } from './src/shared/process-identity.ts';
      console.log(JSON.stringify(captureProcessStartToken(${process.pid})));
    `], { cwd: process.cwd(), env: { ...process.env, TZ: timezone }, stdout: 'pipe', stderr: 'pipe' });
    if (child.exitCode !== 0) throw new Error(new TextDecoder().decode(child.stderr));
    return JSON.parse(new TextDecoder().decode(child.stdout).trim());
  };
  const utc = capture('UTC');
  expect(utc).not.toBeNull();
  expect(capture('America/New_York')).toBe(utc);
  expect(capture('Asia/Kathmandu')).toBe(utc);
});


it.skipIf(process.platform === 'linux' || process.platform === 'win32')('recognises a start token recorded in local time by older releases, and nothing else', () => {
  const sameProcess = (token: string, timezone: string): boolean => {
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { isSameProcess } from './src/shared/process-identity.ts';
      console.log(JSON.stringify(isSameProcess(${process.pid}, ${JSON.stringify(token)})));
    `], { cwd: process.cwd(), env: { ...process.env, TZ: timezone }, stdout: 'pipe', stderr: 'pipe' });
    if (child.exitCode !== 0) throw new Error(new TextDecoder().decode(child.stderr));
    return JSON.parse(new TextDecoder().decode(child.stdout).trim());
  };
  const localToken = (timezone: string): string => startTokenFromSpawnResult('ps-lstart', process.pid,
    spawnSync('ps', ['-p', String(process.pid), '-o', 'lstart='], { encoding: 'utf-8', env: { ...process.env, LC_ALL: 'C', LANG: 'C', TZ: timezone } }))!;

  const pinned = captureProcessStartToken(process.pid)!;
  expect(pinned.startsWith('utc:')).toBe(true);
  expect(isSameProcess(process.pid, pinned)).toBe(true);
  expect(sameProcess(localToken('America/New_York'), 'America/New_York')).toBe(true);
  expect(sameProcess(localToken('Asia/Kathmandu'), 'America/New_York')).toBe(false);
  expect(sameProcess('Mon Jan  1 00:00:00 2001', 'America/New_York')).toBe(false);
  expect(isSameProcess(process.pid, 'utc:Mon Jan  1 00:00:00 2001')).toBe(false);
});
