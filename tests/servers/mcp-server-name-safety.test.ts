import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const SAFE_NAME = /^[a-zA-Z0-9_-]+$/;

describe('MCP server name safety (#2473)', () => {
  it('every server key declared in plugin/.mcp.json is colon/dot-free and MCP-safe', () => {
    const mcpJsonPath = join(import.meta.dir, '..', '..', 'plugin', '.mcp.json');
    const config = JSON.parse(readFileSync(mcpJsonPath, 'utf-8')) as {
      mcpServers: Record<string, unknown>;
    };
    const serverNames = Object.keys(config.mcpServers ?? {});
    expect(serverNames.length).toBeGreaterThan(0);
    for (const name of serverNames) {
      expect(name).not.toContain(':');
      expect(name).not.toContain('.');
      expect(name).toMatch(SAFE_NAME);
    }
  });

  it('every registered MCP tool name is colon/dot-free and within the 64-char fully-qualified budget', () => {
    const serverSrcPath = join(import.meta.dir, '..', '..', 'src', 'servers', 'mcp-server.ts');
    const src = readFileSync(serverSrcPath, 'utf-8');

    const toolNames = Array.from(src.matchAll(/^\s{4}name: '([^']+)',?$/gm)).map(m => m[1]);
    expect(toolNames.length).toBeGreaterThan(5);

    const QUALIFIED_PREFIX = 'mcp__plugin_memindex_mcp-search__';
    for (const tool of toolNames) {
      expect(tool).not.toContain(':');
      expect(tool).not.toContain('.');
      expect(tool).toMatch(SAFE_NAME);
      expect((QUALIFIED_PREFIX + tool).length).toBeLessThanOrEqual(64);
    }
  });

  it('every registered MCP tool name starts with an alphanumeric character (#3288)', () => {
    const serverSrcPath = join(import.meta.dir, '..', '..', 'src', 'servers', 'mcp-server.ts');
    const src = readFileSync(serverSrcPath, 'utf-8');

    const toolNames = Array.from(src.matchAll(/^\s{4}name: '([^']+)',?$/gm)).map(m => m[1]);
    expect(toolNames.length).toBeGreaterThan(5);

    for (const tool of toolNames) {
      expect(tool).toMatch(/^[a-zA-Z0-9]/);
    }
  });
});
