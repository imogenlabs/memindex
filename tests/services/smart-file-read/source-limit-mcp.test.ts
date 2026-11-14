import { expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { removeTree } from '../../../src/shared/safe-remove.js';

for (const name of ['smart_outline', 'smart_unfold']) {
  it(`${name} rejects oversized source before parsing`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'memindex-source-mcp-'));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    // Only the availability probe should run; parsing this file is a failure.
    writeFileSync(join(bin, 'tree-sitter'), '#!/bin/sh\n[ "$1" = --version ] && exit 0\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(root, 'large.ts'), 'x'.repeat(512 * 1024 + 1));
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith('MEMINDEX_')) env[key] = value;
    }
    Object.assign(env, {
      HOME: root, MEMINDEX_DATA_DIR: join(root, 'data'),
      MEMINDEX_RUNTIME: 'server', MEMINDEX_WORKER_AUTOSTART: 'false',
      PATH: `${bin}:${process.env.PATH}`,
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve(import.meta.dir, '../../../src/servers/mcp-server.ts')],
      cwd: root, env, stderr: 'pipe',
    });
    transport.stderr?.on('data', () => {});
    const client = new Client({ name: 'source-limit-fixture', version: '1' });
    try {
      await client.connect(transport);
      const result = await client.callTool({ name, arguments: { file_path: 'large.ts', ...(name === 'smart_unfold' ? { symbol_name: 'f' } : {}) } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('Source file exceeds 512 KiB; read it directly instead.');
    } finally {
      await client.close();
      await transport.close();
      removeTree(root, tmpdir());
    }
  });
}
