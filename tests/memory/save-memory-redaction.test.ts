import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { saveMemory } from '../../src/services/memory/save-memory.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';
import { getNativeContentOperation } from '../../src/services/sync/CloudSync.js';

const SECRET = 'sk-ant-' + 'FAKE0'.repeat(5); // anthropic_key pattern, fake value

const ENV_KEYS = [
  'MEMINDEX_REDACT_ENABLED',
  'MEMINDEX_REDACT_GENERIC_ENABLED',
  'MEMINDEX_REDACT_DISABLED_BUILTINS',
  'MEMINDEX_REDACT_CUSTOM_PATTERNS',
] as const;
let original: Array<string | undefined>;

function enableRedaction(
  enabled: boolean,
  options: { generic?: boolean; customPatterns?: Array<{ name: string; regex: string }> } = {},
): void {
  process.env.MEMINDEX_REDACT_ENABLED = String(enabled);
  process.env.MEMINDEX_REDACT_GENERIC_ENABLED = options.generic ? 'true' : 'false';
  process.env.MEMINDEX_REDACT_DISABLED_BUILTINS = '';
  process.env.MEMINDEX_REDACT_CUSTOM_PATTERNS = JSON.stringify(options.customPatterns ?? []);
  _resetRedactionConfigCache();
}

function fakeManager(chromaSync: unknown = null) {
  const store = new SessionStore(':memory:');
  const manager = {
    getConnection: () => store.db,
    getSessionStore: () => store,
    getCloudSync: () => null,
    getChromaSync: () => chromaSync,
  };
  return { manager, store };
}

beforeEach(() => {
  original = ENV_KEYS.map(key => process.env[key]);
  enableRedaction(true);
});

afterEach(() => {
  ENV_KEYS.forEach((key, index) => {
    if (original[index] === undefined) delete process.env[key];
    else process.env[key] = original[index];
  });
  _resetRedactionConfigCache();
});

describe('saveMemory redaction', () => {
  it('redacts storage and Chroma payload when enabled', () => {
    const chromaCalls: any[] = [];
    const { manager, store } = fakeManager({ syncObservation: async (...a: any[]) => { chromaCalls.push(a); } });
    try {
      const result = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done` });
      const row = store.db.query('SELECT title, narrative FROM observations WHERE id = ?').get(result.id) as { title: string; narrative: string };
      expect(row.narrative).not.toContain(SECRET);
      expect(row.title).not.toContain(SECRET);
      expect(JSON.stringify(chromaCalls)).not.toContain(SECRET);
    } finally { store.close(); }
  });

  it('stores verbatim when disabled (default)', () => {
    enableRedaction(false);
    const { manager, store } = fakeManager();
    try {
      const result = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done` });
      const row = store.db.query('SELECT narrative FROM observations WHERE id = ?').get(result.id) as { narrative: string };
      expect(row.narrative).toContain(SECRET);
    } finally { store.close(); }
  });

  it('redacts an explicit title carrying a secret; whitespace-only title falls back to derivation', () => {
    const { manager, store } = fakeManager();
    try {
      const a = saveMemory(manager as any, 'notes', { title: `Deploy ${SECRET}`, text: 'plain body' });
      expect(a.title).not.toContain(SECRET);
      const b = saveMemory(manager as any, 'notes', { title: '   ', text: `token ${SECRET} done` });
      expect(b.title).not.toContain(SECRET);
      expect(b.title.length).toBeGreaterThan(0);
    } finally { store.close(); }
  });

  it('redacts metadata values but keeps identity keys; fingerprint replay still deduplicates', () => {
    const { manager, store } = fakeManager();
    try {
      const input = { text: 'a note', metadata: { sourceFingerprint: 'fp-1', note: `see ${SECRET}` } };
      const first = saveMemory(manager as any, 'notes', input);
      const row = store.db.query('SELECT metadata FROM observations WHERE id = ?').get(first.id) as { metadata: string };
      expect(row.metadata).not.toContain(SECRET);
      expect(row.metadata).toContain('fp-1');
      const replay = saveMemory(manager as any, 'notes', input);
      expect(replay.id).toBe(first.id);
      expect(replay.duplicate).toBe(true);
    } finally { store.close(); }
  });

  it('toggle off->on creates a clean new row; replay returns the historical row as stored', () => {
    const { manager, store } = fakeManager();
    try {
      enableRedaction(false);
      const raw = saveMemory(manager as any, 'notes', { text: `token ${SECRET}`, metadata: { sourceFingerprint: 'fp-t' } });
      enableRedaction(true);
      const clean = saveMemory(manager as any, 'notes', { text: `token ${SECRET}` });
      expect(clean.id).not.toBe(raw.id);
      const row = store.db.query('SELECT narrative FROM observations WHERE id = ?').get(clean.id) as { narrative: string };
      expect(row.narrative).not.toContain(SECRET);
      const replay = saveMemory(manager as any, 'notes', { text: `token ${SECRET}`, metadata: { sourceFingerprint: 'fp-t' } });
      expect(replay.id).toBe(raw.id);
    } finally { store.close(); }
  });

  it('distinct secrets redacting to identical text deduplicate by content hash', () => {
    const { manager, store } = fakeManager();
    try {
      const a = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done` });
      const b = saveMemory(manager as any, 'notes', { text: `token sk-ant-${'OTHER0'.repeat(5)} done` });
      expect(b.id).toBe(a.id);
    } finally { store.close(); }
  });

  it('refuses oversize text when enabled, stores verbatim when disabled', () => {
    const { manager, store } = fakeManager();
    try {
      const big = 'x'.repeat(1_024 * 1024 + 1);
      expect(() => saveMemory(manager as any, 'notes', { text: big })).toThrow(/redaction limit/);
      enableRedaction(false);
      const ok = saveMemory(manager as any, 'notes', { text: big });
      expect(ok.id).toBeGreaterThan(0);
    } finally { store.close(); }
  });

  it('replays an oversize note saved while redaction was off instead of refusing it', () => {
    const { manager, store } = fakeManager();
    try {
      const big = 'y'.repeat(1_024 * 1024 + 1);
      enableRedaction(false);
      const raw = saveMemory(manager as any, 'notes', { text: big, metadata: { sourceFingerprint: 'fp-big' } });
      enableRedaction(true);
      const replay = saveMemory(manager as any, 'notes', { text: big, metadata: { sourceFingerprint: 'fp-big' } });
      expect(replay.id).toBe(raw.id);
      expect(replay.duplicate).toBe(true);
      const countBefore = (store.db.query('SELECT count(*) AS n FROM observations').get() as any).n;
      expect(() => saveMemory(manager as any, 'notes', { text: big })).toThrow(/redaction limit/);
      expect((store.db.query('SELECT count(*) AS n FROM observations').get() as any).n).toBe(countBefore);
    } finally { store.close(); }
  });

  it('generic patterns redact bearer tokens; innocent prose false positive is pinned', () => {
    enableRedaction(true, { generic: true });
    const { manager, store } = fakeManager();
    try {
      const a = saveMemory(manager as any, 'notes', { text: 'Authorization: Bearer abcdefgh12345678' });
      const rowA = store.db.query('SELECT narrative FROM observations WHERE id = ?').get(a.id) as { narrative: string };
      expect(rowA.narrative).not.toContain('abcdefgh12345678');
      const b = saveMemory(manager as any, 'notes', { text: 'the password: correcthorse is documented' });
      const rowB = store.db.query('SELECT narrative FROM observations WHERE id = ?').get(b.id) as { narrative: string };
      expect(rowB.narrative).not.toContain('correcthorse');
    } finally { store.close(); }
  });

  it('redacts metadata keys carrying a secret (top-level, nested and in arrays)', () => {
    const { manager, store } = fakeManager();
    try {
      const result = saveMemory(manager as any, 'notes', {
        text: 'a note',
        metadata: { [SECRET]: 'v', nested: { [SECRET]: 1 }, list: [{ [SECRET]: 'x' }] },
      });
      const row = store.db.query('SELECT metadata FROM observations WHERE id = ?').get(result.id) as { metadata: string };
      expect(row.metadata).not.toContain(SECRET);
    } finally { store.close(); }
  });

  it('keeps metadata.project as the routing project (project limitation)', () => {
    const { manager, store } = fakeManager();
    try {
      const project = `proj-${SECRET}`;
      const result = saveMemory(manager as any, 'notes', { text: 'a note', metadata: { project } });
      expect(result.project).toBe(project);
      const row = store.db.query('SELECT project FROM observations WHERE id = ?').get(result.id) as { project: string };
      expect(row.project).toBe(project);
    } finally { store.close(); }
  });

  it('redacts non-scalar values under identity keys, keeps string identity scalars', () => {
    const { manager, store } = fakeManager();
    try {
      const input = { text: 'a note', metadata: { platformSource: { leak: SECRET }, sourceFingerprint: 'fp-x' } };
      const first = saveMemory(manager as any, 'notes', input);
      const row = store.db.query('SELECT metadata FROM observations WHERE id = ?').get(first.id) as { metadata: string };
      expect(row.metadata).not.toContain(SECRET);
      expect(row.metadata).toContain('fp-x');
      const replay = saveMemory(manager as any, 'notes', input);
      expect(replay.id).toBe(first.id);
    } finally { store.close(); }
  });

  it('keeps the secret out of the real cloud sync body when enabled', () => {
    const { manager, store } = fakeManager();
    try {
      const result = saveMemory(manager as any, 'notes', { text: `token ${SECRET} done`, metadata: { note: `see ${SECRET}` } });
      const body = getNativeContentOperation(store.db, 'observation', String(result.id), 'test-device')!.operation.body;
      expect(body).not.toContain(SECRET);
    } finally { store.close(); }
  });

  it('preserves recognized import sources jira and github-review during redaction while redacting other sources', () => {
    enableRedaction(true, { customPatterns: [{ name: 'tracker', regex: 'jira' }] });
    const { manager, store } = fakeManager();
    try {
      const legacy = saveMemory(manager as any, 'notes', {
        text: 'original ticket',
        metadata: { sourceFingerprint: 'jira:PROJ-1' },
      });
      const updated = saveMemory(manager as any, 'notes', {
        text: 'updated ticket',
        upsert: true,
        metadata: { source: 'jira', platformSource: 'jira', sourceFingerprint: 'jira:PROJ-1' },
      });
      expect(updated.id).toBe(legacy.id);

      const other = saveMemory(manager as any, 'notes', {
        text: 'other note',
        metadata: { source: 'jira-custom' },
      });
      const otherRow = store.db.query('SELECT metadata FROM observations WHERE id = ?').get(other.id) as { metadata: string };
      expect(otherRow.metadata).not.toContain('jira-custom');
    } finally { store.close(); }
  });
});
