import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import { isTreeSitterCliAvailable } from '../../src/services/smart-file-read/tree-sitter-bin-path.js';

const mcpServerPath = fileURLToPath(new URL('../../src/servers/mcp-server.ts', import.meta.url));

describe('smart_search file paths', () => {
  it('reports paths that smart_outline opens in every list, when path narrows the search and when it does not', async () => {
    if (!isTreeSitterCliAvailable()) return;
    const cwd = mkdtempSync(join(tmpdir(), 'memindex-smart-search-paths-'));
    const dataDir = mkdtempSync(join(tmpdir(), 'memindex-smart-search-data-'));
    mkdirSync(join(cwd, 'pkg', 'inner'), { recursive: true });
    writeFileSync(join(cwd, 'pkg', 'inner', 'widget-store.ts'), 'export function widgetStore() { return 1; }\n');
    writeFileSync(join(cwd, 'pkg', 'inner', 'widget-notes.ts'), 'export const notes = 1;\n');

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [mcpServerPath],
      cwd,
      stderr: 'pipe',
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: cwd,
        MEMINDEX_DATA_DIR: dataDir,
        MEMINDEX_WORKER_AUTOSTART: 'false',
        MEMINDEX_RUNTIME: 'worker',
      },
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    try {
      await client.connect(transport);
      const store = join('pkg', 'inner', 'widget-store.ts');
      const notes = join('pkg', 'inner', 'widget-notes.ts');
      for (const path of ['pkg', './pkg/', join(cwd, 'pkg'), undefined]) {
        const label = String(path);
        const search = await client.callTool({ name: 'smart_search', arguments: { query: 'widget', ...(path ? { path } : {}) } });
        const text = (search.content as Array<{ text: string }>)[0].text;
        expect(text, label).toContain(`function widgetStore (${store}:1)`);
        expect(text, label).toContain(`📁 ${store} (`);
        expect(text, label).toContain(`\n  ${notes} (`);
        const reportedStore = [...text.matchAll(/([^\s(]*widget-store\.ts)/g)].map(match => match[1]);
        const reportedNotes = [...text.matchAll(/([^\s(]*widget-notes\.ts)/g)].map(match => match[1]);
        expect(reportedStore.length, label).toBe(2);
        expect(reportedNotes.length, label).toBe(1);
        for (const filePath of reportedStore) expect(filePath, label).toBe(store);
        for (const filePath of reportedNotes) expect(filePath, label).toBe(notes);
        for (const filePath of new Set([...reportedStore, ...reportedNotes])) {
          const outline = await client.callTool({ name: 'smart_outline', arguments: { file_path: filePath } });
          expect(outline.isError, `${label} ${filePath}`).not.toBe(true);
          expect(JSON.stringify(outline.content), `${label} ${filePath}`).not.toContain('ENOENT');
        }
      }
    } finally {
      await client.close().catch(() => {});
      removeTree(cwd, tmpdir());
      removeTree(dataDir, tmpdir());
    }
  }, 120_000);
});
