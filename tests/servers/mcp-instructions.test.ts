import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { RECORDED_NOTE, serverInstructions } from '../../src/shared/mcp-recorded-note.js';

// Codex answered "MemIndex is working read-only" (12 Dec 2026) while its hooks were recording:
// it only saw search tools. The search and save_memory descriptions now say the session is recorded.
async function startServer(): Promise<{ instructions?: string; tools: Array<{ name: string; description: string }> }> {
  const dataDir = mkdtempSync(join(tmpdir(), 'mcp-recorded-note-'));
  try {
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '../../src/servers/mcp-server.ts')], {
      env: { ...process.env, MEMINDEX_DATA_DIR: dataDir, MEMINDEX_WORKER_AUTOSTART: 'false' }, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore',
    });
    const send = (msg: unknown) => { child.stdin.write(JSON.stringify(msg) + '\n'); child.stdin.flush(); };
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const reader = child.stdout.getReader();
    const reply = () => text.split('\n').slice(0, -1).find(l => l.includes('"id":2'));
    const init = () => text.split('\n').slice(0, -1).find(l => l.includes('"id":1'));
    let text = '';
    const deadline = Date.now() + 20_000;
    try {
      while (!reply() && Date.now() < deadline) {
        const next = await Promise.race([reader.read(), Bun.sleep(Math.max(0, deadline - Date.now())).then(() => null)]);
        if (!next || next.done) break;
        text += new TextDecoder().decode(next.value);
      }
    } finally {
      child.kill();
    }
    const line = reply();
    if (!line) throw new Error(`no tools/list reply within 20 s: ${text.slice(0, 300)}`);
    return { instructions: JSON.parse(init() ?? '{}').result?.instructions, tools: JSON.parse(line).result.tools };
  } finally {
    removeTree(dataDir, tmpdir());
  }
}

describe('MemIndex tools say the session is recorded', () => {
  it('the note says recording is automatic and memory is not read-only', () => {
    expect(RECORDED_NOTE).toContain('records this session automatically');
    expect(RECORDED_NOTE).toContain('not read-only');
    expect(RECORDED_NOTE).toContain('MCP only records nothing on its own');
  });

  it('search and save_memory start with the note in the real tools/list reply', async () => {
    const { tools } = await startServer();
    for (const name of ['search', 'save_memory']) {
      expect(tools.find(t => t.name === name)?.description.startsWith(RECORDED_NOTE)).toBe(true);
    }
  }, 30_000);

  it('the server instructions every agent gets at start are the note', async () => {
    const { instructions } = await startServer();
    expect(instructions).toBe(RECORDED_NOTE);
  }, 30_000);

  it("Grok's startup context follows the same note", () => {
    expect(serverInstructions('# Recent work')).toBe(`${RECORDED_NOTE}\n\n# Recent work`);
    expect(serverInstructions(undefined)).toBe(RECORDED_NOTE);
    expect(serverInstructions('')).toBe(RECORDED_NOTE);
  });
});
