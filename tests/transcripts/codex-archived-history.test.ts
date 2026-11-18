import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { findCodexSessions, readCodexSession } from '../../src/services/transcripts/chats/codex.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, tmpdir()); });
const tempRoot = () => { const root = mkdtempSync(join(tmpdir(), 'memindex-codex-archive-')); roots.push(root); return root; };
const write = (directory: string, id: string) => {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `rollout-${id}.jsonl`);
  writeFileSync(file, [
    { type: 'session_meta', payload: { id, cwd: '/work/project' } },
    { timestamp: '2026-11-02T12:00:00Z', type: 'response_item', payload: { type: 'message', role: 'user', content: 'archived task' } },
  ].map(record => JSON.stringify(record)).join('\n'));
  return file;
};

describe('Codex archived history', () => {
  it('finds live and archived rollouts under the selected profile', async () => {
    const profile = tempRoot();
    const live = write(join(profile, 'sessions', '2026', '11', '02'), 'live');
    const archived = write(join(profile, 'archived_sessions'), 'archived');
    const files = findCodexSessions(join(profile, 'sessions'));
    expect(files.map(file => file.transcriptPath)).toEqual([live, archived]);
    expect((await readCodexSession(files[1])).sessionId).toBe('archived');
  });

  it('still finds archived history when no sessions folder remains', () => {
    const profile = tempRoot();
    const archived = write(join(profile, 'archived_sessions'), 'archived');
    expect(findCodexSessions(join(profile, 'sessions')).map(file => file.transcriptPath)).toEqual([archived]);
  });

  it('retains prompt identities, record timestamps and mtime after archival', async () => {
    const profile = tempRoot();
    const live = write(join(profile, 'sessions'), 'same-session');
    const before = await readCodexSession(findCodexSessions(join(profile, 'sessions'))[0]);
    const modified = statSync(live).mtimeMs;
    const archive = join(profile, 'archived_sessions');
    mkdirSync(archive);
    const moved = join(archive, 'rollout-same-session.jsonl');
    renameSync(live, moved);
    const after = await readCodexSession(findCodexSessions(join(profile, 'sessions'))[0]);
    expect(after.sessionId).toBe(before.sessionId);
    expect(after.events).toEqual(before.events);
    expect(statSync(moved).mtimeMs).toBe(modified);
  });

  it('keeps an explicit scan folder bounded and avoids duplicate archives from a profile scan', () => {
    const profile = tempRoot();
    const custom = write(join(profile, 'custom'), 'custom');
    const archived = write(join(profile, 'archived_sessions'), 'archived');
    expect(findCodexSessions(join(profile, 'custom')).map(file => file.transcriptPath)).toEqual([custom]);
    expect(findCodexSessions(profile).map(file => file.transcriptPath).sort()).toEqual([archived, custom].sort());
  });
});
