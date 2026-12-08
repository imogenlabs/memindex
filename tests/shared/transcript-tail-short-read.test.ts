import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { extractAdvisorCalls } from '../../src/shared/advisor-transcript.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const dirs: string[] = [];

afterEach(() => {
  mock.restore();
  for (const dir of dirs.splice(0)) removeTree(dir, tmpdir());
});

function transcript(content: string): string {
  const dir = fs.mkdtempSync(join(tmpdir(), 'transcript-short-read-'));
  dirs.push(dir);
  const filePath = join(dir, 'transcript.jsonl');
  fs.writeFileSync(filePath, content);
  return filePath;
}

function limitReads(bytes: number): void {
  const read = fs.readSync;
  spyOn(fs, 'readSync').mockImplementation(((fd: number, buffer: Buffer, offset: number, length: number, position: number) =>
    read(fd, buffer, offset, Math.min(length, bytes), position)) as typeof fs.readSync);
}

describe('transcript tail short reads', () => {
  it('captures complete advisor results and their original offsets across short reads', () => {
    const user = JSON.stringify({ type: 'user', message: { content: 'Explain 日本語' } });
    const call = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-07-06T05:00:01.000Z',
      message: {
        content: [{ type: 'server_tool_use', id: 'srvtoolu_short', name: 'advisor' }],
      },
    });
    const result = JSON.stringify({
      type: 'assistant',
      message: {
        content: [{
          type: 'advisor_tool_result',
          tool_use_id: 'srvtoolu_short',
          content: { type: 'advisor_result', text: 'Complete advice 🚀' },
        }],
      },
    });
    const filePath = transcript([user, call, result].join('\n'));
    limitReads(7);
    const calls = extractAdvisorCalls(filePath, { currentTurnOnly: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].advice).toBe('Complete advice 🚀');
    expect(calls[0].lastUserMessage).toBe('Explain 日本語');
    expect(calls[0].transcriptByteOffset).toBe(Buffer.byteLength(user) + 1);
  });

  it('does not append zero bytes if the transcript shrinks between stat and read', () => {
    const user = JSON.stringify({ type: 'user', message: { content: 'Shrink test' } });
    const call = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-07-06T05:00:01.000Z',
      message: {
        content: [{ type: 'server_tool_use', id: 'srvtoolu_shrink', name: 'advisor' }],
      },
    });
    const result = JSON.stringify({
      type: 'assistant',
      message: {
        content: [{
          type: 'advisor_tool_result',
          tool_use_id: 'srvtoolu_shrink',
          content: { type: 'advisor_result', text: 'Kept advice' },
        }],
      },
    });
    const kept = [user, call, result].join('\n');
    const filePath = transcript(kept + '\n{"trailing":"removed"}');
    const read = fs.readSync;
    let firstRead = true;
    spyOn(fs, 'readSync').mockImplementation(((fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
      if (firstRead) {
        firstRead = false;
        fs.truncateSync(filePath, Buffer.byteLength(kept));
      }
      return read(fd, buffer, offset, length, position);
    }) as typeof fs.readSync);
    const calls = extractAdvisorCalls(filePath, { currentTurnOnly: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].advice).toBe('Kept advice');
  });
});
