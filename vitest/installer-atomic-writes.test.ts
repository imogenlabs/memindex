import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const interrupted = vi.hoisted(() => ({ enabled: false }));
vi.mock('fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      if (!interrupted.enabled) return fs.writeFileSync(...args);
      fs.writeFileSync(args[0], 'partial');
      throw new Error('simulated interrupted write');
    },
    writeSync: (...args: Parameters<typeof fs.writeSync>) => {
      if (interrupted.enabled) {
        fs.writeSync(args[0], Buffer.from('partial'));
        throw new Error('simulated interrupted write');
      }
      return fs.writeSync(...args);
    },
  };
});

import { writeMcpJsonConfig } from '../src/services/integrations/McpIntegrations.js';
import { configureCursorMcp, writeCursorRegistry } from '../src/utils/cursor-utils.js';

afterEach(() => { interrupted.enabled = false; });

it.each([
  ['MCP configuration', (file: string) => writeMcpJsonConfig(file, '/fixture/mcp-server.cjs')],
  ['Cursor MCP configuration', (file: string) => configureCursorMcp(file, '/fixture/mcp-server.cjs')],
  ['Cursor project registry', (file: string) => writeCursorRegistry(file, {})],
] as const)('preserves the existing %s when staging a replacement fails', (_label, replace) => {
  const directory = mkdtempSync(path.resolve('.scratch/auth-tests/installer-write-'));
  const configPath = path.join(directory, 'mcp.json');
  const original = '{"theme":"dark","mcpServers":{"other":{"command":"other-tool"}}}\n';
  writeFileSync(configPath, original, { mode: 0o600 });
  interrupted.enabled = true;

  expect(() => replace(configPath)).toThrow('simulated interrupted write');
  expect(readFileSync(configPath, 'utf8')).toBe(original);
  expect(statSync(configPath).mode & 0o777).toBe(0o600);
  expect(readdirSync(directory)).toEqual(['mcp.json']);
});

it.each([
  'CursorHooksInstaller', 'AntigravityCliHooksInstaller', 'OpenClawInstaller',
  'OpenCodeInstaller', 'KimiHooksInstaller', 'McpIntegrations', 'GrokBotInstaller', 'OmpHooksInstaller',
])('%s stages configuration and hook replacements before publishing them', installer => {
  const source = readFileSync(path.join('src/services/integrations', `${installer}.ts`), 'utf8');
  expect(source).not.toMatch(/\bwriteFileSync\s*\(/);
  expect(source).not.toMatch(/\bcopyFileSync\s*\(/);
  expect(source).toMatch(/\bwrite(?:Json)?FileAtomic\s*\(/);
});
