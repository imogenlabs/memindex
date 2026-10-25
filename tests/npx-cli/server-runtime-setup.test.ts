import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { normalizeRuntimeFlag } from '../../src/npx-cli/commands/server-runtime-setup.js';

const repoRoot = join(__dirname, '..', '..');

describe('server-runtime-setup — install planning (#2543)', () => {
  it('normalizeRuntimeFlag accepts worker/server/server-beta and the default', () => {
    expect(normalizeRuntimeFlag(undefined)).toBe('worker');
    expect(normalizeRuntimeFlag('')).toBe('worker');
    expect(normalizeRuntimeFlag('worker')).toBe('worker');
    expect(normalizeRuntimeFlag('server')).toBe('server');
    expect(normalizeRuntimeFlag('server-beta')).toBe('server');
    expect(normalizeRuntimeFlag('SERVER')).toBe('server');
    expect(normalizeRuntimeFlag('bogus')).toBeNull();
  });
});

describe('install --runtime server help text', () => {
  const cli = readFileSync(join(repoRoot, 'src/npx-cli/index.ts'), 'utf-8');
  const install = readFileSync(join(repoRoot, 'src/npx-cli/commands/install.ts'), 'utf-8');
  const helpLine = cli.split('\n').find(line => line.includes('install --runtime worker|server'));

  function functionBody(name: string): string {
    const start = install.indexOf(`async function ${name}(`);
    expect(start).toBeGreaterThan(-1);
    return install.slice(start, install.indexOf('\n}\n', start));
  }

  it('describes the server runtime as MemIndex hosting, not a stack the installer starts', () => {
    expect(helpLine).toBeDefined();
    expect(helpLine).toContain('MemIndex hosting');
    expect(helpLine).not.toContain('docker');
    const setup = functionBody('setupServerRuntimeNonInteractive');
    expect(setup).not.toMatch(/spawn|exec|docker/);
    expect(setup).toContain('MEMINDEX_SERVER_API_KEY');
  });

  it('never creates a key itself: the account key comes from the hosting welcome email', () => {
    expect(install).not.toContain('bootstrapServerApiKey');
    expect(install).not.toContain('MEMINDEX_SERVER_DATABASE_URL');
  });

  it('does not claim to inject the IDE MCP config, which the installer only prints', () => {
    expect(functionBody('setupServerRuntimeNonInteractive')).toContain('IDE MCP config target for hosting');
    expect(helpLine).not.toContain('injects the IDE MCP config');
  });
});
