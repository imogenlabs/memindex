import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { RECORDED_NOTE } from '../../src/servers/mcp-instructions.js';

// Codex answered "MemIndex is working read-only" (12 Dec 2026) while its hooks were recording:
// it only saw search tools. The search and save_memory descriptions now say the session is recorded.
async function listTools(): Promise<Array<{ name: string; description: string }>> {
  const dataDir = mkdtempSync(join(tmpdir(), 'mcp-recorded-note-'));
  try {
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '../../src/servers/mcp-server.ts')], {
      env: { ...process.env, MEMINDEX_DATA_DIR: dataDir }, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore',
    });
    const send = (msg: unknown) => { child.stdin.write(JSON.stringify(msg) + '\n'); child.stdin.flush(); };
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const reader = child.stdout.getReader();
    let text = '';
    const deadline = Date.now() + 20_000;
    while (!text.split('\n').some(l => l.includes('"id":2')) && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    child.kill();
    return JSON.parse(text.split('\n').find(l => l.includes('"id":2'))!).result.tools;
  } finally {
    removeTree(dataDir, tmpdir());
  }
}

describe('MemIndex tools say the session is recorded', () => {
  it('the note says recording is automatic and memory is not read-only', () => {
    expect(RECORDED_NOTE).toContain('records this session automatically');
    expect(RECORDED_NOTE).toContain('not read-only');
  });

  it('search and save_memory start with the note in the real tools/list reply', async () => {
    const tools = await listTools();
    for (const name of ['search', 'save_memory']) {
      expect(tools.find(t => t.name === name)?.description.startsWith(RECORDED_NOTE)).toBe(true);
    }
  }, 30_000);
});
