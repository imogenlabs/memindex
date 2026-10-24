import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';

const commandPath = join(import.meta.dir, '../../src/cli/hook-command.ts');

async function capture(platforms: string[], grokEnvironment: boolean, event?: { toolName: string; toolInput: unknown }) {
  const root = mkdtempSync(join(tmpdir(), 'grok-hook-capture-'));
  const data = join(root, 'data');
  const project = join(root, 'project');
  for (const dir of ['home', 'data', 'project', 'grok']) mkdirSync(join(root, dir));
  writeFileSync(join(project, '.git'), 'gitdir: nonexistent-fixture-boundary\n');
  const payload = { hookEventName: 'post_tool_use', sessionId: 'grok-session', cwd: project,
    toolName: 'write_file', toolInput: { target_file: 'app.ts', content: 'hello' },
    toolResult: { status: 'completed' }, toolUseId: 'native-1',
    // A compatible Claude plugin can receive translated fields too. It must
    // still yield to native Grok recording, not create a second source/session.
    session_id: 'grok-session', tool_name: 'Write', tool_input: { file_path: 'app.ts', content: 'hello' },
    tool_response: { status: 'completed' }, tool_use_id: 'native-1', ...event };
  for (const platform of platforms) {
    const child = Bun.spawn([process.execPath, '--eval',
      `const { hookCommand } = await import(${JSON.stringify(commandPath)}); process.exit(await hookCommand(${JSON.stringify(platform)}, 'observation', {skipExit:true}));`], {
      cwd: project, env: sanitizeEnv({ PATH: process.env.PATH, HOME: join(root, 'home'),
        CLAUDE_CONFIG_DIR: join(root, 'home', '.claude'), GROK_HOME: join(root, 'grok'),
        MEMINDEX_DATA_DIR: data, MEMINDEX_WORKER_PORT: '1', MEMINDEX_WORKER_AUTOSTART: 'false',
        MEMINDEX_RUNTIME: 'worker', MEMINDEX_TELEMETRY: '0', MEMINDEX_SKIP_TOOLS: '',
        ...(grokEnvironment ? { GROK_HOOK_EVENT: 'post_tool_use', GROK_SESSION_ID: 'grok-session' } : {}),
      }), stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
    });
    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
    const guard = setTimeout(() => child.kill(), 10_000);
    try {
      const [exit, stdout, stderr] = await Promise.all([child.exited,
        new Response(child.stdout).text(), new Response(child.stderr).text()]);
      expect({ exit, stderr }).toMatchObject({ exit: 0 });
      if (platform === 'grok') expect(stdout).toBe('');
    } finally { clearTimeout(guard); }
  }
  const spool = join(data, 'state', 'hook-spool');
  const files = existsSync(spool) ? readdirSync(spool).filter(name => name.endsWith('.json')) : [];
  return { project, entries: files.map(name => JSON.parse(readFileSync(join(spool, name), 'utf8'))) };
}

describe('Grok observation recording and Claude coexistence', () => {
  test('native Grok tool completion enters the common spool with its project and call identity', async () => {
    const { entries, project } = await capture(['grok'], true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'observation', payload: {
      contentSessionId: 'grok-session', platformSource: 'grok', cwd: project, toolName: 'Write',
      toolInput: { target_file: 'app.ts', file_path: 'app.ts', content: 'hello' },
      toolResponse: { status: 'completed' }, toolUseId: 'native-1',
    } });
  });

  test('auto-discovered Claude Code plugin plus native Grok hooks record exactly once', async () => {
    const { entries } = await capture(['claude-code', 'grok', 'claude', 'grok'], true);
    expect(entries).toHaveLength(1);
    expect(entries[0].payload.platformSource).toBe('grok');
  });

  test('Claude Code keeps recording when it runs outside a Grok hook process', async () => {
    const { entries } = await capture(['claude-code'], false);
    expect(entries).toHaveLength(1);
    expect(entries[0].payload.platformSource).toBe('claude');
  });

  test('Grok use_tool wrappers do not record MemIndex retrieval recursively', async () => {
    const { entries } = await capture(['grok'], true, { toolName: 'use_tool',
      toolInput: { tool_name: 'mcp-search__search', tool_input: { query: 'project decision' } } });
    expect(entries).toHaveLength(0);
  });
});
