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
  const root = mkdtempSync(join(tmpdir(), 'memindex-copilot-hook-'));
  roots.push(root);
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(home); mkdirSync(project);
  const env = sanitizeEnv({ ...process.env, HOME: home, USERPROFILE: home,
    COPILOT_HOME: join(root, 'copilot'), CLAUDE_CONFIG_DIR: join(root, 'claude'),
    MEMINDEX_DATA_DIR: join(root, 'memory'), MEMINDEX_ENV_FILE: join(root, 'memory', '.env'),
    MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: '1',
    MEMINDEX_RUNTIME: 'worker', MEMINDEX_TELEMETRY_ENABLED: 'false', MEMINDEX_WORKER_AUTOSTART: 'false',
  });
  return { root, project, run(payload: unknown, event = 'observation', setupSource = '') {
    const child = Bun.spawnSync([process.execPath, '--eval', `
      ${setupSource}
      const { hookCommand } = await import(${JSON.stringify(join(repoRoot, 'src/cli/hook-command.ts'))});
      process.exit(await hookCommand('copilot-cli', ${JSON.stringify(event)}));
    `], { cwd: project, env: sanitizeEnv(env), stdin: Buffer.from(JSON.stringify(payload)), stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
    const spool = join(root, 'memory', 'state', 'hook-spool');
    const entries = (existsSync(spool) ? readdirSync(spool) : []).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(join(spool, String(name)), 'utf8')))
      .filter(entry => entry.kind === 'observation').sort((a, b) => a.enqueuedAtEpochMs - b.enqueuedAtEpochMs);
    return { code: child.exitCode, output: child.stdout.toString(), stderr: child.stderr.toString(), entries };
  } };
}

describe('Copilot CLI hooks through hook-command and the observation spool', () => {
  it('records a camelCase postToolUse as one observation from the copilot-cli source', () => {
    const f = fixture();
    const result = f.run({ sessionId: 'cop-session', timestamp: 1234567890, cwd: f.project, toolName: 'bash',
      toolArgs: { command: 'ls' }, toolResult: { resultType: 'success', textResultForLlm: 'a.txt' } });
    expect(result.code).toBe(0);
    expect(result.output).toBe('');
    expect(result.entries.map(entry => entry.payload)).toEqual([
      { contentSessionId: 'cop-session', platformSource: 'copilot-cli', cwd: f.project, toolName: 'Bash', toolInput: { command: 'ls' }, toolResponse: 'a.txt' },
    ]);
  });

  it('records a PascalCase PostToolUse and a postToolUseFailure', () => {
    const f = fixture();
    const post = f.run({ hook_event_name: 'PostToolUse', session_id: 'cop-session', cwd: f.project, tool_name: 'edit',
      tool_input: { path: 'a.txt' }, tool_result: { result_type: 'success', text_result_for_llm: 'edited' } });
    expect(post.entries.map(entry => [entry.payload.toolName, entry.payload.toolResponse])).toEqual([['Edit', 'edited']]);
    const failed = f.run({ sessionId: 'cop-session', cwd: f.project, toolName: 'bash', toolArgs: { command: 'false' }, error: 'exit 1' });
    expect(failed.entries.map(entry => entry.payload.toolResponse)).toEqual(['edited', { error: 'exit 1' }]);
  });

  it('answers sessionStart with the cached context as top-level additionalContext', () => {
    const f = fixture();
    const result = f.run({ sessionId: 'cop-start', timestamp: 1234567890, cwd: f.project, source: 'new' }, 'context', `
      const { mkdirSync, writeFileSync } = await import('node:fs');
      mkdirSync(process.env.MEMINDEX_DATA_DIR, { recursive: true });
      writeFileSync(process.env.MEMINDEX_DATA_DIR + '/settings.json', JSON.stringify({
        MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false', MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: 'false',
      }));
      const { getProjectContext } = await import(${JSON.stringify(join(repoRoot, 'src/utils/project-name.ts'))});
      const { contextCacheKeys, writeContextCache } = await import(${JSON.stringify(join(repoRoot, 'src/shared/context-cache.ts'))});
      writeContextCache(contextCacheKeys(getProjectContext(process.cwd()).allProjects, 'copilot-cli', false), 'Earlier Copilot session: keep the migration reversible.', Date.now());
    `);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toEqual({ additionalContext: 'Earlier Copilot session: keep the migration reversible.' });
    expect(result.entries).toEqual([]);
  });

  it('skips a recursive MemIndex search call', () => {
    const f = fixture();
    const result = f.run({ sessionId: 'cop-session', cwd: f.project, toolName: 'memindex-mem_search', toolArgs: { query: 'x' }, toolResult: { resultType: 'success', textResultForLlm: 'x' } });
    expect(result.entries).toEqual([]);
  });
});
