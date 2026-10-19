import { describe, expect, it } from 'bun:test';
import {
  HermesConfigShapeError,
  putMcpServer,
  removeMcpServer,
  restoreMemoryProvider,
  selectMemoryProvider,
} from '../src/services/integrations/hermes-config-yaml.js';

describe('Hermes config edits on files other editors wrote', () => {
  it('edits beside a leading byte-order mark instead of adding a second memory block', () => {
    const original = '\uFEFFmemory:\n  memory_enabled: true\n';
    const { text, receipt } = selectMemoryProvider(original, 'memindex');
    expect(text).toBe('\uFEFFmemory:\n  provider: memindex\n  memory_enabled: true\n');
    expect(text.match(/^memory:/gm)).toBeNull();
    expect(text.split('memory:').length - 1).toBe(1);
    expect(restoreMemoryProvider(text, 'memindex', receipt)).toBe(original);
  });

  it('keeps the mark and the CRLF endings when it adds an MCP server', () => {
    const original = '\uFEFFmcp_servers:\r\n  other:\r\n    command: x\r\n';
    const { text } = putMcpServer(original, 'memindex', { command: 'node', args: ['mcp-server.cjs'] });
    expect(text.startsWith('\uFEFFmcp_servers:\r\n')).toBe(true);
    expect(text.split('mcp_servers:').length - 1).toBe(1);
  });

  it('refuses a file whose root keys are all indented, and changes nothing', () => {
    const original = '  memory:\n    memory_enabled: true\n';
    expect(() => selectMemoryProvider(original, 'memindex')).toThrow(HermesConfigShapeError);
  });

  it('refuses an indented root that follows a document marker or a directive', () => {
    for (const original of ['---\n  memory:\n    provider: old\n', '%YAML 1.2\n---\n  memory:\n    provider: old\n']) {
      expect(() => selectMemoryProvider(original, 'memindex')).toThrow(HermesConfigShapeError);
    }
  });

  it('still edits a normal root that follows a document marker', () => {
    const { text } = selectMemoryProvider('---\nmemory:\n  memory_enabled: true\n', 'memindex');
    expect(text).toBe('---\nmemory:\n  provider: memindex\n  memory_enabled: true\n');
  });

  it('gives back a file that held only the mark once the added block is removed', () => {
    const selected = selectMemoryProvider('\uFEFF', 'memindex');
    expect(restoreMemoryProvider(selected.text, 'memindex', selected.receipt)).toBe('\uFEFF');
    const put = putMcpServer('\uFEFF', 'memindex', { command: 'node', args: ['mcp-server.cjs'] });
    expect(removeMcpServer(put.text, 'memindex', put.receipt)).toBe('\uFEFF');
  });
});
