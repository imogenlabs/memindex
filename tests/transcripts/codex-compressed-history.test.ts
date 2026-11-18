import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as zlib from 'node:zlib';
import { removeTree } from '../../src/shared/safe-remove.js';
import { findCodexSessions, readCodexSession } from '../../src/services/transcripts/chats/codex.js';
import { scanZstdFramesInFile } from '../../src/services/transcripts/zstd-frames.js';

const compress = (zlib as unknown as { zstdCompressSync(data: Buffer, options?: { params: Record<number, number> }): Buffer }).zstdCompressSync;
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, tmpdir()); });
const fixture = () => {
  const profile = mkdtempSync(join(tmpdir(), 'memindex-codex-zstd-'));
  roots.push(profile);
  const sessions = join(profile, 'sessions');
  mkdirSync(sessions);
  return { profile, sessions };
};
const rollout = (text: string, id?: string) => Buffer.from([
  { type: 'session_meta', payload: { id, cwd: '/work/project' } },
  { timestamp: '2026-11-02T12:00:00Z', type: 'response_item', payload: { type: 'message', role: 'user', content: text } },
].map(record => JSON.stringify(record)).join('\n'));
const write = (directory: string, name: string, raw: Buffer, compressed: boolean) => {
  const path = join(directory, name + (compressed ? '.jsonl.zst' : '.jsonl'));
  writeFileSync(path, compressed ? compress(raw) : raw);
  return path;
};

describe('Codex compressed history', () => {
  it('retains UTF-8 prompts and source bytes and mtime', async () => {
    const { sessions } = fixture();
    const text = 'preserve this request: ' + '漢字🙂\n'.repeat(5000);
    const path = write(sessions, 'rollout-cold', rollout(text, 'cold'), true);
    const bytes = readFileSync(path);
    const mtime = statSync(path).mtimeMs;
    const [file] = findCodexSessions(sessions);
    const session = await readCodexSession(file);
    expect(session.sessionId).toBe('cold');
    expect(session.events.filter(event => event.kind === 'prompt').map(event => event.text)).toEqual([text]);
    expect(readFileSync(path)).toEqual(bytes);
    expect(statSync(path).mtimeMs).toBe(mtime);
  });

  it('prefers the plain sibling and keeps fallback identities after compression', async () => {
    const { sessions } = fixture();
    const raw = rollout('same task');
    const plain = write(sessions, 'rollout-legacy', raw, false);
    const before = await readCodexSession(findCodexSessions(sessions)[0]);
    const compressed = write(sessions, 'rollout-legacy', raw, true);
    expect(findCodexSessions(sessions).map(file => file.transcriptPath)).toEqual([plain]);
    unlinkSync(plain);
    const [file] = findCodexSessions(sessions);
    expect(file.transcriptPath).toBe(compressed);
    const after = await readCodexSession(file);
    expect(after.sessionId).toBe('rollout-legacy');
    expect(after.events).toEqual(before.events);
  });

  it('reads compressed archive files with the same plain-sibling rule', () => {
    const { profile, sessions } = fixture();
    const archived = join(profile, 'archived_sessions');
    mkdirSync(archived);
    const cold = write(archived, 'rollout-cold', rollout('cold'), true);
    write(archived, 'rollout-transition', rollout('stale'), true);
    const plain = write(archived, 'rollout-transition', rollout('current'), false);
    expect(findCodexSessions(sessions).map(file => file.transcriptPath)).toEqual([cold, plain]);
  });

  it('decodes concatenated frames before interpreting a split UTF-8 sequence', async () => {
    const { sessions } = fixture();
    const raw = rollout('漢字🙂', 'frames');
    const split = raw.indexOf(Buffer.from('🙂')) + 1;
    const path = join(sessions, 'rollout-frames.jsonl.zst');
    writeFileSync(path, Buffer.concat([compress(raw.subarray(0, split)), compress(raw.subarray(split))]));
    const session = await readCodexSession(findCodexSessions(sessions)[0]);
    expect(session.events.filter(event => event.kind === 'prompt').map(event => event.text)).toEqual(['漢字🙂']);
  });

  for (const damaged of ['corrupt', 'truncated', 'empty']) {
    it(`rejects ${damaged} compressed sources`, async () => {
      const { sessions } = fixture();
      const path = write(sessions, 'rollout-damaged', rollout('task'), true);
      const bytes = readFileSync(path);
      writeFileSync(path, damaged === 'corrupt' ? Buffer.from('not a Zstandard frame')
        : damaged === 'empty' ? Buffer.alloc(0) : bytes.subarray(0, bytes.length - 1));
      await expect(readCodexSession(findCodexSessions(sessions)[0])).rejects.toThrow();
    });
  }

  it('propagates decoder failures after structural validation', async () => {
    const { sessions } = fixture();
    const checksumFlag = (zlib.constants as unknown as { ZSTD_c_checksumFlag: number }).ZSTD_c_checksumFlag;
    const bytes = compress(rollout('task'), { params: { [checksumFlag]: 1 } });
    bytes[bytes.length - 1] ^= 1;
    const path = join(sessions, 'rollout-checksum.jsonl.zst');
    writeFileSync(path, bytes);
    expect(scanZstdFramesInFile(path, 0, bytes.length).tornStart).toBeNull();
    await expect(readCodexSession(findCodexSessions(sessions)[0])).rejects.toThrow();
  });
});
