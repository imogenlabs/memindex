import { expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { planProjectMove } from '../../../src/services/infrastructure/ProjectMovePlan.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

it('holds unregistered sessions for review while keeping registered sessions eligible', () => {
  const root = mkdtempSync(join(tmpdir(), 'move-plan-registration-'));
  const dbPath = join(root, 'memindex.db');
  const store = new SessionStore(dbPath);
  try {
    const prompt = 'CAT-1 Catalog /repos/catalog/src/main.ts';
    store.createSDKSession('unregistered', 'source', prompt);
    const registered = store.createSDKSession('registered', 'source', prompt);
    store.ensureMemorySessionIdRegistered(registered, 'memory-registered');
    const report = planProjectMove({ from: 'source', to: 'target', dbPath, rules: {
      target: { keys: ['CAT'], words: ['Catalog'], paths: ['repos/catalog*'] },
    } });
    expect(report.sessions.find(s => s.sessionId === 'unregistered')).toMatchObject({
      classification: 'undecided', memorySessionId: null,
    });
    expect(report.sessions.find(s => s.sessionId === 'unregistered')?.reason).toContain('memory session');
    expect(report.sessions.find(s => s.memorySessionId === 'memory-registered')?.classification).toBe('move');
  } finally { store.close(); removeTree(root, tmpdir()); }
});
