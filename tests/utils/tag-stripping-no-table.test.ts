import { afterEach, describe, expect, it } from 'bun:test';
import { stripMemoryTags } from '../../src/utils/tag-stripping.js';

const OriginalInt32Array = globalThis.Int32Array;

afterEach(() => {
  globalThis.Int32Array = OriginalInt32Array;
});

describe('stripMemoryTags avoids per-character Int32Array allocation', () => {
  it('strips balanced and nested memory tags without allocating an Int32Array table', () => {
    let int32Allocations = 0;
    globalThis.Int32Array = new Proxy(OriginalInt32Array, {
      construct(target, args, newTarget) {
        int32Allocations++;
        return Reflect.construct(target, args, newTarget);
      },
    });

    expect(stripMemoryTags('plain text without angle brackets')).toBe('plain text without angle brackets');
    expect(stripMemoryTags('before <private attr="x">secret</private> after')).toBe('before  after');
    expect(stripMemoryTags('<private>outer <private>inner</private> tail</private> ok')).toBe('ok');
    expect(stripMemoryTags('<private unclosed')).toBe('<private unclosed');
    expect(int32Allocations).toBe(0);
  });
});
