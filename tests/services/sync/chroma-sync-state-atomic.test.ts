import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as atomicJson from '../../../src/shared/atomic-json.js';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { ChromaSyncState } from '../../../src/services/sync/ChromaSyncState.js';
import { forceBuiltInVectorSearchForTesting } from '../../../src/services/sync/native-vector/backend.js';

const project = 'atomic-project';

function statePath(dataDir: string): string {
  return join(dataDir, 'chroma-sync-state.json');
}

describe('ChromaSyncState atomic persistence', () => {
  let dataDir: string;
  let previousDataDir: string | undefined;

  beforeEach(() => {
    forceBuiltInVectorSearchForTesting(false);
    previousDataDir = process.env.MEMINDEX_DATA_DIR;
    dataDir = mkdtempSync(join(tmpdir(), 'memindex-state-atomic-'));
    process.env.MEMINDEX_DATA_DIR = dataDir;
    ChromaSyncState.resetCacheForTests();
  });

  afterEach(() => {
    forceBuiltInVectorSearchForTesting(null);
    ChromaSyncState.resetCacheForTests();
    if (previousDataDir === undefined) {
      delete process.env.MEMINDEX_DATA_DIR;
    } else {
      process.env.MEMINDEX_DATA_DIR = previousDataDir;
    }
  });

  it('treats a truncated state file as empty instead of throwing', () => {
    writeFileSync(statePath(dataDir), '{ "broken": ', 'utf8');

    expect(() => ChromaSyncState.get(project)).not.toThrow();
    expect(ChromaSyncState.get(project).observations).toBe(0);
  });

  it('reads a state file that carries a UTF-8 BOM', () => {
    const payload = JSON.stringify({ [project]: { observations: 7, summaries: 0, prompts: 0 } });
    writeFileSync(statePath(dataDir), '\uFEFF' + payload, 'utf8');

    expect(ChromaSyncState.get(project).observations).toBe(7);
  });

  it('persists without leaving a fixed-name temp file behind', () => {
    ChromaSyncState.replace(project, { observations: 3, summaries: 0, prompts: 0 });

    expect(existsSync(statePath(dataDir))).toBe(true);
    expect(existsSync(`${statePath(dataDir)}.tmp`)).toBe(false);
    expect(readdirSync(dataDir).filter(name => name.endsWith('.tmp'))).toEqual([]);

    const written = JSON.parse(readFileSync(statePath(dataDir), 'utf8'));
    expect(written[project].observations).toBe(3);
  });

  it('keeps progress in memory after a failed checkpoint and persists it on the next change', () => {
    ChromaSyncState.replace(project, { observations: 3, summaries: 0, prompts: 0 });
    const write = spyOn(atomicJson, 'writeJsonFileAtomic').mockImplementation(() => {
      throw Object.assign(new Error('file locked'), { code: 'EPERM' });
    });
    const now = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(now);
    try {
      expect(() => ChromaSyncState.bump(project, 'observations', 4)).not.toThrow();
      ChromaSyncState.flush();
      expect(ChromaSyncState.get(project).observations).toBe(4);
      expect(JSON.parse(readFileSync(statePath(dataDir), 'utf8'))[project].observations).toBe(3);
      write.mockRestore();
      ChromaSyncState.flush();
      expect(JSON.parse(readFileSync(statePath(dataDir), 'utf8'))[project].observations).toBe(3);
      clock.mockReturnValue(now + 6000);
      ChromaSyncState.bump(project, 'summaries', 2);
      ChromaSyncState.flush();
      expect(JSON.parse(readFileSync(statePath(dataDir), 'utf8'))[project]).toMatchObject({ observations: 4, summaries: 2 });
    } finally {
      write.mockRestore();
      clock.mockRestore();
    }
  });

  it('saves a recovery gap during the progress-write cooldown so restart still retries it', () => {
    ChromaSyncState.replace(project, { observations: 3, summaries: 0, prompts: 50 });
    const write = spyOn(atomicJson, 'writeJsonFileAtomic').mockImplementation(() => {
      throw Object.assign(new Error('file locked'), { code: 'EPERM' });
    });
    const clock = spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      ChromaSyncState.bump(project, 'observations', 4);
      write.mockRestore();
      ChromaSyncState.markPending(project, 'prompts', [12]);
      ChromaSyncState.resetCacheForTests();
      expect(ChromaSyncState.get(project).prompts).toBe(50);
      expect(ChromaSyncState.getPending(project, 'prompts')).toEqual([12]);
    } finally {
      write.mockRestore();
      clock.mockRestore();
    }
  });

  it('retries saving the same recovery gap after its first write fails', () => {
    ChromaSyncState.replace(project, { observations: 3, summaries: 0, prompts: 50 });
    const write = spyOn(atomicJson, 'writeJsonFileAtomic').mockImplementation(() => {
      throw new Error('file locked');
    });
    try {
      expect(() => ChromaSyncState.markPending(project, 'prompts', [12])).toThrow('file locked');
      write.mockRestore();
      ChromaSyncState.markPending(project, 'prompts', [12]);
      ChromaSyncState.resetCacheForTests();
      expect(ChromaSyncState.getPending(project, 'prompts')).toEqual([12]);
    } finally {
      write.mockRestore();
    }
  });

  it('refuses a rebuild or fragment replacement when the recovery checkpoint cannot be saved', () => {
    ChromaSyncState.replace(project, { observations: 3, summaries: 0, prompts: 0 });
    const write = spyOn(atomicJson, 'writeJsonFileAtomic').mockImplementation(() => {
      throw new Error('file locked');
    });
    try {
      expect(() => ChromaSyncState.markAllForRebuild()).toThrow('file locked');
      expect(() => ChromaSyncState.markFragmentReconciliation(project, 'observations', 1)).toThrow('file locked');
    } finally {
      write.mockRestore();
    }
  });
});
