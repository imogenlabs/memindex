import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_CHROMA_MEMORY_LIMIT_MB,
  MIN_CHROMA_MEMORY_LIMIT_MB,
  parseChromaMemoryLimitBytes,
  readProcessTreeMemoryBytes,
  sumTreeMemory,
} from '../../../src/services/sync/chroma-memory-cap.js';

const MB = 1024 * 1024;

describe('chroma-mcp memory cap (AMEM-79)', () => {
  it('reads MEMINDEX_CHROMA_MEMORY_LIMIT_MB, keeps the default for nonsense, and treats 0 as off', () => {
    expect(parseChromaMemoryLimitBytes(undefined)).toBe(DEFAULT_CHROMA_MEMORY_LIMIT_MB * MB);
    expect(parseChromaMemoryLimitBytes('')).toBe(DEFAULT_CHROMA_MEMORY_LIMIT_MB * MB);
    expect(parseChromaMemoryLimitBytes('lots')).toBe(DEFAULT_CHROMA_MEMORY_LIMIT_MB * MB);
    expect(parseChromaMemoryLimitBytes('-5')).toBe(DEFAULT_CHROMA_MEMORY_LIMIT_MB * MB);
    expect(parseChromaMemoryLimitBytes(' 4096 ')).toBe(4096 * MB);
    expect(parseChromaMemoryLimitBytes('10')).toBe(MIN_CHROMA_MEMORY_LIMIT_MB * MB);
    expect(parseChromaMemoryLimitBytes('0')).toBeNull();
    // settings.json may hold plain numbers.
    expect(parseChromaMemoryLimitBytes(0)).toBeNull();
    expect(parseChromaMemoryLimitBytes(4096)).toBe(4096 * MB);
    expect(parseChromaMemoryLimitBytes(1.5)).toBe(DEFAULT_CHROMA_MEMORY_LIMIT_MB * MB);
  });

  it('adds up the whole uvx -> uv -> python tree and nothing beside it', () => {
    const rows = [
      { pid: 10, ppid: 1, bytes: 5 * MB },     // uvx
      { pid: 11, ppid: 10, bytes: 20 * MB },   // uv
      { pid: 12, ppid: 11, bytes: 900 * MB },  // python chroma-mcp
      { pid: 13, ppid: 12, bytes: 75 * MB },   // a helper python started
      { pid: 20, ppid: 1, bytes: 4000 * MB },  // someone else's process
    ];
    expect(sumTreeMemory(rows, 10)).toBe(1000 * MB);
    expect(sumTreeMemory(rows, 99)).toBeNull();
  });

  it('measures a real process tree on this machine', async () => {
    const bytes = await readProcessTreeMemoryBytes(process.pid);
    expect(bytes).not.toBeNull();
    expect(bytes!).toBeGreaterThan(MB);
  });
});
