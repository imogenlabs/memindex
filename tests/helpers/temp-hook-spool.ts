import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { HookSpool, type HookSpoolEntry, type HookSpoolKind } from '../../src/shared/hook-spool.js';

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
