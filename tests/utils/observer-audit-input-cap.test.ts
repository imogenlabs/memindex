import { describe, expect, it } from 'bun:test';
import { truncateObserverAuditInput } from '../../src/utils/observer-audit.js';

describe('truncateObserverAuditInput byte-budget truncation', () => {
  it('caps multibyte CJK strings by UTF-8 byte length rather than UTF-16 code units', () => {
    const cjk = '漢'.repeat(50); // 150 UTF-8 bytes
    const out = truncateObserverAuditInput(cjk, 30);
    expect(out.endsWith('…[TRUNCATED]')).toBe(true);
    const prefix = out.slice(0, -'…[TRUNCATED]'.length);
    expect(Buffer.byteLength(prefix, 'utf8')).toBeLessThanOrEqual(30);
    expect(prefix).toBe('漢'.repeat(10));
  });

  it('does not split surrogate pairs at the byte boundary', () => {
    const emojis = '🚀'.repeat(10); // 4 bytes each
    const out = truncateObserverAuditInput(emojis, 10);
    expect(out.endsWith('…[TRUNCATED]')).toBe(true);
    const prefix = out.slice(0, -'…[TRUNCATED]'.length);
    expect(prefix).toBe('🚀🚀');
    expect(Buffer.byteLength(prefix, 'utf8')).toBe(8);
  });
});
