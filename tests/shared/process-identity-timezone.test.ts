import { expect, it } from 'bun:test';
import { captureProcessStartToken, isSameProcess } from '../../src/shared/process-identity.js';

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


it.skipIf(process.platform === 'linux' || process.platform === 'win32')('refuses legacy unpinned timestamps as proof of process ownership', () => {
  const token = captureProcessStartToken(process.pid)!;
  expect(token.startsWith('utc:')).toBe(true);
  expect(isSameProcess(process.pid, token)).toBe(true);
  expect(isSameProcess(process.pid, token.slice(4))).toBe(false);
});
