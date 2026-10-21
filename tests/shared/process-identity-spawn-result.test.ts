import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { startTokenFromSpawnResult } from '../../src/shared/process-identity.js';
import { logger } from '../../src/utils/logger.js';

describe('startTokenFromSpawnResult', () => {
  let warnSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    warnSpy = spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('returns null for a non-zero status, without warning', () => {
    expect(startTokenFromSpawnResult('ps-lstart', 123, { status: 1, stdout: 'ignored' })).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('returns null and warns when a killed probe reports success with no stdout', () => {
    expect(startTokenFromSpawnResult('powershell-cim', 123, { status: 0, stdout: undefined })).toBeNull();
    expect(startTokenFromSpawnResult('powershell-cim', 123, { status: 0 })).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('returns null and warns when stdout is a non-string (Buffer with no encoding)', () => {
    expect(startTokenFromSpawnResult('ps-lstart', 123, { status: 0, stdout: Buffer.from('x') })).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('returns null WITHOUT warning for a status-0 empty read (process already gone)', () => {
    expect(startTokenFromSpawnResult('powershell-cim', 123, { status: 0, stdout: '   \n' })).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('returns the trimmed token for a successful read, without warning', () => {
    expect(
      startTokenFromSpawnResult('powershell-cim', 123, { status: 0, stdout: '20260921120000.123456\r\n' })
    ).toBe('20260921120000.123456');
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
