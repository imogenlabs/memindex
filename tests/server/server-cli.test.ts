import { describe, expect, it } from 'bun:test';
import { startCommandWantsDaemon } from '../../src/server/runtime/ServerService.js';

describe('server CLI start mode (#2444)', () => {
  it('runs in the foreground by default (no flags)', () => {
    expect(startCommandWantsDaemon([])).toBe(false);
  });

  it('detaches into a daemon only when --daemon is passed', () => {
    expect(startCommandWantsDaemon(['--daemon'])).toBe(true);
    expect(startCommandWantsDaemon(['-d'])).toBe(true);
  });

  it('ignores unrelated flags and stays foreground', () => {
    expect(startCommandWantsDaemon(['--verbose'])).toBe(false);
    expect(startCommandWantsDaemon(['--port', '9999'])).toBe(false);
  });
});
