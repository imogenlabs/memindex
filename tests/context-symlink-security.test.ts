import { afterEach, describe, expect, it } from 'bun:test';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { removeTree } from '../src/shared/safe-remove.js';
import { writeContextFile } from '../src/utils/cursor-utils.js';
import { injectContextIntoMarkdownFile } from '../src/utils/context-injection.js';
import { writeWindsurfContextFile } from '../src/services/integrations/WindsurfHooksInstaller.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, dirname(root)); });

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'memindex-context-security-'));
  roots.push(root);
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  const victim = join(root, 'private.txt');
  writeFileSync(victim, 'keep this');
  return { root, workspace, victim };
}

describe('context writers refuse repository symlinks', () => {
  for (const [name, directory, filename, writer] of [
    ['Cursor', '.cursor', 'memindex-context.mdc', writeContextFile],
    ['Windsurf', '.windsurf', 'memindex-context.md', writeWindsurfContextFile],
  ] as const) {
    it(`${name} ignores a planted predictable temp-file link`, () => {
      const { workspace, victim } = fixture();
      const rules = join(workspace, directory, 'rules');
      mkdirSync(rules, { recursive: true });
      symlinkSync(victim, join(rules, filename + '.tmp'));
      writer(workspace, 'new context');
      expect(readFileSync(victim, 'utf8')).toBe('keep this');
      expect(readFileSync(join(rules, filename), 'utf8')).toContain('new context');
    });

    for (const component of [directory, `${directory}/rules`]) {
      it(`${name} refuses a linked ${component} directory`, () => {
        const { root, workspace, victim } = fixture();
        const outside = join(root, 'outside');
        mkdirSync(join(outside, 'rules'), { recursive: true });
        const planted = join(workspace, component);
        mkdirSync(dirname(planted), { recursive: true });
        symlinkSync(outside, planted);
        expect(() => writer(workspace, 'new context')).toThrow(/symlink/i);
        expect(readFileSync(victim, 'utf8')).toBe('keep this');
      });
    }

    it(`${name} refuses a linked context file`, () => {
      const { workspace, victim } = fixture();
      const rules = join(workspace, directory, 'rules');
      mkdirSync(rules, { recursive: true });
      symlinkSync(victim, join(rules, filename));
      expect(() => writer(workspace, 'new context')).toThrow(/symlink/i);
      expect(readFileSync(victim, 'utf8')).toBe('keep this');
    });
  }

  for (const file of ['.roo/rules/memindex-context.md', '.github/copilot-instructions.md', 'WARP.md']) {
    it(`markdown injection refuses a linked ${file}`, () => {
      const { workspace, victim } = fixture();
      const target = join(workspace, file);
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(victim, target);
      expect(() => injectContextIntoMarkdownFile(target, 'context')).toThrow(/symlink/i);
      expect(readFileSync(victim, 'utf8')).toBe('keep this');
    });
  }

  it('markdown injection refuses a linked workspace directory', () => {
    const { root, workspace } = fixture();
    const outside = join(root, 'outside');
    mkdirSync(join(outside, 'rules'), { recursive: true });
    symlinkSync(outside, join(workspace, '.roo'));
    expect(() => injectContextIntoMarkdownFile(join(workspace, '.roo/rules/memindex-context.md'), 'context', undefined, workspace)).toThrow(/symlink/i);
  });

  it('Windsurf install refuses a linked placeholder file when the worker is unavailable', async () => {
    const { root, workspace, victim } = fixture();
    const rules = join(workspace, '.windsurf/rules');
    mkdirSync(rules, { recursive: true });
    symlinkSync(victim, join(rules, 'memindex-context.md'));
    const plugin = join(root, 'plugin');
    mkdirSync(join(plugin, 'scripts'), { recursive: true });
    writeFileSync(join(plugin, 'scripts/worker-service.cjs'), '');
    writeFileSync(join(plugin, 'scripts/hook-runner.cjs'), '');
    const source = join(import.meta.dir, '../src/services/integrations/WindsurfHooksInstaller.ts');
    const child = Bun.spawn([process.execPath, '-e', `globalThis.fetch = async () => { throw new Error('offline fixture'); }; const { installWindsurfHooks } = await import(${JSON.stringify(source)}); process.exitCode = await installWindsurfHooks();`], {
      cwd: workspace,
      env: { ...process.env, HOME: join(root, 'home'), MEMINDEX_DATA_DIR: join(root, 'data'), CLAUDE_PLUGIN_ROOT: plugin, PLUGIN_ROOT: plugin },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [status, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(status).toBe(1);
    expect(output + error).toMatch(/symlink/i);
    expect(readFileSync(victim, 'utf8')).toBe('keep this');
  });

  it('Roo install refuses a linked context ancestor outside its workspace', async () => {
    const { root, workspace, victim } = fixture();
    const outside = join(root, 'outside');
    mkdirSync(join(outside, 'rules'), { recursive: true });
    symlinkSync(outside, join(workspace, '.roo'));
    const plugin = join(root, 'plugin');
    mkdirSync(join(plugin, 'scripts'), { recursive: true });
    writeFileSync(join(plugin, 'scripts/mcp-server.cjs'), '');
    const source = join(import.meta.dir, '../src/services/integrations/McpIntegrations.ts');
    const child = Bun.spawn([process.execPath, '-e', `const { MCP_IDE_INSTALLERS } = await import(${JSON.stringify(source)}); process.exitCode = await MCP_IDE_INSTALLERS['roo-code']();`], {
      cwd: workspace,
      env: { ...process.env, HOME: join(root, 'home'), MEMINDEX_DATA_DIR: join(root, 'data'), CLAUDE_PLUGIN_ROOT: plugin, PLUGIN_ROOT: plugin },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [status, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(status).toBe(1);
    expect(output + error).toMatch(/symlink/i);
    expect(readFileSync(victim, 'utf8')).toBe('keep this');
    expect(() => readFileSync(join(outside, 'rules/memindex-context.md'))).toThrow();
  });
});

describe('context writers keep ordinary repository files usable', () => {
  it('writes through a link that stays in the workspace and keeps the link', () => {
    const { workspace } = fixture();
    const real = join(workspace, 'CLAUDE.md');
    writeFileSync(real, '# Project\n');
    symlinkSync('CLAUDE.md', join(workspace, 'WARP.md'));
    injectContextIntoMarkdownFile(join(workspace, 'WARP.md'), 'context');
    expect(lstatSync(join(workspace, 'WARP.md')).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, 'utf8')).toContain('context');
  });

  it('keeps an existing file mode and gives a new file the umask default', () => {
    const { workspace } = fixture();
    const existing = join(workspace, 'WARP.md');
    writeFileSync(existing, '# Project\n');
    chmodSync(existing, 0o664);
    injectContextIntoMarkdownFile(existing, 'context');
    expect(statSync(existing).mode & 0o777).toBe(0o664);
    const fresh = join(workspace, '.github/copilot-instructions.md');
    injectContextIntoMarkdownFile(fresh, 'context', undefined, workspace);
    expect(statSync(fresh).mode & 0o777).toBe(0o666 & ~process.umask());
    const previous = process.umask(0o077);
    try {
      const strict = join(workspace, 'AGENTS.md');
      injectContextIntoMarkdownFile(strict, 'context');
      expect(statSync(strict).mode & 0o777).toBe(0o600);
    } finally {
      process.umask(previous);
    }
  });
});
