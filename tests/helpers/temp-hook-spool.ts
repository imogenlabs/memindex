import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { HookSpool, type HookSpoolEntry, type HookSpoolKind } from '../../src/shared/hook-spool.js';

/**
 * Points MEMINDEX_DATA_DIR at a fresh temp dir so write-hook handlers spool
 * into it (resolveDataDir() is read at use time). Call from beforeEach and
 * call the returned restore() from afterEach.
 */
export function useTempHookSpoolDataDir(): { dataDir: string; restore: () => void } {
  const savedDataDir = process.env.MEMINDEX_DATA_DIR;
  const dataDir = mkdtempSync(join(tmpdir(), 'memindex-hook-spool-test-'));
  process.env.MEMINDEX_DATA_DIR = dataDir;
  return {
    dataDir,
    restore: () => {
      if (savedDataDir === undefined) delete process.env.MEMINDEX_DATA_DIR;
      else process.env.MEMINDEX_DATA_DIR = savedDataDir;
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export function spooledEntries(kind?: HookSpoolKind): HookSpoolEntry[] {
  const entries = new HookSpool().entries();
  return kind ? entries.filter(entry => entry.kind === kind) : entries;
}
