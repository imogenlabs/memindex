import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const repoRoot = join(import.meta.dir, '..', '..');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, tmpdir()); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memindex-muse-hook-'));
  roots.push(root);
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(home); mkdirSync(project);
  const env = sanitizeEnv({ ...process.env, HOME: home, USERPROFILE: home,
    XDG_CONFIG_HOME: join(root, 'config'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
    MEMINDEX_DATA_DIR: join(root, 'memory'), MEMINDEX_ENV_FILE: join(root, 'memory', '.env'),
    MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: '1',
    MEMINDEX_RUNTIME: 'worker', MEMINDEX_TELEMETRY_ENABLED: 'false', MEMINDEX_WORKER_AUTOSTART: 'false',
  });
  return { root, project, run(payload: unknown, event = 'observation', setupSource = '') {
    const child = Bun.spawnSync([process.execPath, '--eval', `
      ${setupSource}
      const { hookCommand } = await import(${JSON.stringify(join(repoRoot, 'src/cli/hook-command.ts'))});
      process.exit(await hookCommand('muse', ${JSON.stringify(event)}));
    `], { cwd: project, env: sanitizeEnv(env), stdin: Buffer.from(JSON.stringify(payload)), stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
    const spool = join(root, 'memory', 'state', 'hook-spool');
    const entries = (existsSync(spool) ? readdirSync(spool) : []).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(join(spool, String(name)), 'utf8')))
      .filter(entry => entry.kind === 'observation').sort((a, b) => a.enqueuedAtEpochMs - b.enqueuedAtEpochMs);
    return { code: child.exitCode, output: child.stdout.toString(), stderr: child.stderr.toString(), entries };
  } };
}

describe('Muse PostToolBatch through hook-command and observation spool', () => {
  it('injects cached previous-session context through the real SessionStart command without a worker or model', () => {
    const f = fixture();
    const result = f.run({ hook_event_name: 'SessionStart', session_id: 'muse-start', cwd: f.project }, 'context', `
      const { mkdirSync, writeFileSync } = await import('node:fs');
      mkdirSync(process.env.MEMINDEX_DATA_DIR, { recursive: true });
      writeFileSync(process.env.MEMINDEX_DATA_DIR + '/settings.json', JSON.stringify({
        MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false', MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: 'false',
      }));
      const { getProjectContext } = await import(${JSON.stringify(join(repoRoot, 'src/utils/project-name.ts'))});
      const { contextCacheKeys, writeContextCache } = await import(${JSON.stringify(join(repoRoot, 'src/shared/context-cache.ts'))});
      writeContextCache(contextCacheKeys(getProjectContext(process.cwd()).allProjects, 'muse', false), 'Earlier Muse session: keep the migration reversible.', Date.now());
    `);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toEqual({ hookSpecificOutput: {
      hookEventName: 'SessionStart', additionalContext: 'Earlier Muse session: keep the migration reversible.',
    } });
    expect(result.entries).toEqual([]);
  });

  it('writes one observation per call, keeps source and order, and deduplicates a replay', () => {
    const f = fixture();
    const payload = { hook_event_name: 'PostToolBatch', session_id: 'muse-session', cwd: f.project,
      tool_calls: [
        { tool_name: 'Shell', tool_input: { command: 'pwd' }, tool_use_id: 'muse-1', tool_response: 'first' },
        { tool_name: 'Shell', tool_input: { command: 'pwd' }, tool_use_id: 'muse-2', tool_response: 'second' },
      ] };
    const first = f.run(payload);
    expect(first.code).toBe(0);
    expect(first.entries.map(entry => entry.payload)).toEqual([
      { contentSessionId: 'muse-session', platformSource: 'muse', cwd: f.project, toolName: 'Shell', toolInput: { command: 'pwd' }, toolResponse: 'first', toolUseId: 'muse-1' },
      { contentSessionId: 'muse-session', platformSource: 'muse', cwd: f.project, toolName: 'Shell', toolInput: { command: 'pwd' }, toolResponse: 'second', toolUseId: 'muse-2' },
    ]);
    expect(first.output).toBe('');
    expect(f.run(payload).entries).toHaveLength(2);
  });

  it('continues past malformed calls and filters recursive MCP search calls through the real handler', () => {
    const f = fixture();
    const result = f.run({ hook_event_name: 'PostToolBatch', session_id: 'muse-session', cwd: f.project,
      tool_calls: [null, { tool_name: 'mcp__mcp-search__mem_search', tool_input: { query: 'memory' }, tool_use_id: 'recall', tool_response: 'memory' },
        { tool_name: 'Shell', tool_input: {}, tool_use_id: 'kept', tool_response: { error: 'failed' } }] });
    expect(result.code).toBe(0);
    expect(result.entries.map(entry => entry.payload.toolUseId)).toEqual(['kept']);
    expect(result.entries[0].payload.toolResponse).toEqual({ error: 'failed' });
    expect(result.output).toBe('');
  });
});
