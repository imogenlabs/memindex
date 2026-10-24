import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChromaSync } from '../../src/services/sync/ChromaSync.js';
import { CHROMA_RESTORE_MARKER } from '../../src/services/sync/ChromaSyncState.js';
import { ChromaMcpManager } from '../../src/services/sync/ChromaMcpManager.js';
import { ChromaUnavailableError } from '../../src/services/worker/search/errors.js';

test('a missing uvx keeps the restore marker so the reset is retried', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chroma-restore-'));
  const previous = process.env.MEMINDEX_DATA_DIR;
  process.env.MEMINDEX_DATA_DIR = dir;
  const marker = join(dir, CHROMA_RESTORE_MARKER);
  writeFileSync(marker, '');
  const spy = spyOn(ChromaMcpManager.getInstance(), 'callTool').mockRejectedValue(
    new ChromaUnavailableError('uvx executable not found for chroma-mcp'),
  );
  try {
    await expect((new ChromaSync('p') as any).resetRestoredCollection()).rejects.toThrow('uvx executable not found');
    expect(existsSync(marker)).toBe(true);
  } finally {
    spy.mockRestore();
    if (previous === undefined) delete process.env.MEMINDEX_DATA_DIR; else process.env.MEMINDEX_DATA_DIR = previous;
  }
});
