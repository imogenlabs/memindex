import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

const fixture = join(import.meta.dir, 'fixtures/concurrent-revision.ts');
const repo = join(import.meta.dir, '../../..');

function run(dir: string, kind: string, schedule: string, restart = false, failRevision = false, throwLookup = false) {
  dir = realpathSync(dir);
  const home = join(dir, 'home');
  const data = join(dir, 'data');
  mkdirSync(home, { recursive: true });
  mkdirSync(data, { recursive: true });
  const result = spawnSync(process.execPath, [fixture], {
    cwd: repo,
    env: { ...process.env, HOME: home, TMPDIR: dir, MEMINDEX_DATA_DIR: data, CLAUDE_CONFIG_DIR: join(dir, 'config'),
      CHROMA_ROW_KIND: kind, CHROMA_ROW_SCHEDULE: schedule, CHROMA_ROW_RESTART: restart ? '1' : '0',
      CHROMA_FAIL_REVISION: failRevision ? '1' : '0', CHROMA_THROW_LOOKUP: throwLookup ? '1' : '0' },
    timeout: 30_000, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout.trim().split('\n').at(-1)!);
}

function expectCurrent(result: any) {
  const text = result.documents.map((doc: { document: string }) => doc.document).join('\n');
  expect(text).toContain('new green cluster');
  expect(text).not.toContain('retired blue cluster');
  expect(text).not.toContain('obsolete credential');
  expect(result.pending).toEqual([]);
}

describe('backfill and live memory revisions share one row writer', () => {
  for (const kind of ['observation', 'summary', 'prompt']) {
    it(`reads the current ${kind} when a revision finishes before its backfill turn`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'chroma-current-revision-'));
      try {
        const result = run(dir, kind, 'before-turn');
        expect(result.row.sync_rev).toBe('2');
        expect(result.outcome).toBe('completed');
        expect(result.unrelatedProgressed).toBe(true);
        expect(result.revisionFinishedBeforeRelease).toBe(true);
        expectCurrent(result);
        const recovered = run(dir, kind, 'before-turn', true);
        expectCurrent(recovered);
        expect(recovered.targetMutations).toBe(0);
      } finally { removeTree(dir, tmpdir()); }
    });
  }

  for (const kind of ['observation', 'summary']) {
    it(`keeps all ${kind} batches and cleanup ordered across ChromaSync instances`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'chroma-ordered-revision-'));
      try {
        const result = run(dir, kind, 'during-row');
        expect(result.row.sync_rev).toBe('2');
        expect(result.unrelatedProgressed).toBe(true);
        expect(result.revisionFinishedBeforeRelease).toBe(false);
        expectCurrent(result);
        expectCurrent(run(dir, kind, 'during-row', true));
      } finally { removeTree(dir, tmpdir()); }
    });
  }

  for (const kind of ['observation', 'summary', 'prompt']) {
    for (const schedule of ['queued-rehome', 'waiting-rehome']) {
      it(`uses the current ${kind} project after a remap while ${schedule}`, () => {
        const dir = mkdtempSync(join(tmpdir(), 'chroma-rehomed-revision-'));
        try {
          const result = run(dir, kind, schedule);
          expect(result.row.project).toBe('rehome-project');
          expectCurrent(result);
          expect(result.documents.every((doc: any) => doc.metadata.project === 'rehome-project')).toBe(true);
          const recovered = run(dir, kind, schedule, true);
          expectCurrent(recovered);
          expect(recovered.documents.every((doc: any) => doc.metadata.project === 'rehome-project')).toBe(true);
          expect(recovered.targetMutations).toBe(0);
        } finally { removeTree(dir, tmpdir()); }
      });
    }
  }

  it('preserves a failed newer revision for recovery in a fresh process', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chroma-revision-recovery-'));
    try {
      const result = run(dir, 'observation', 'during-row', false, true);
      expect(result.row.sync_rev).toBe('2');
      expect(result.pending).toContain(result.targetId);
      const recovered = run(dir, 'observation', 'during-row', true);
      expectCurrent(recovered);
      expect(recovered.targetMutations).toBeGreaterThan(0);
    } finally { removeTree(dir, tmpdir()); }
  });

  it('releases the row writer after a thrown fragment lookup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chroma-revision-cleanup-error-'));
    try {
      const result = run(dir, 'observation', 'during-row', false, false, true);
      expect(result.rejectedForwards).toBe(1);
      expect(result.row.sync_rev).toBe('3');
      expectCurrent(result);
    } finally { removeTree(dir, tmpdir()); }
  });

  it('keeps the supplied platform for a prompt without a session', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chroma-current-orphan-prompt-'));
    try {
      const result = run(dir, 'prompt', 'orphan-prompt');
      expect(result.row.session_db_id).toBeNull();
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].metadata.platform_source).toBe('codex');
    } finally { removeTree(dir, tmpdir()); }
  });
});
