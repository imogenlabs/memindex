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
  const root = mkdtempSync(join(tmpdir(), 'memindex-devin-hook-'));
  roots.push(root);
  const home = join(root, 'home');
  const project = join(root, 'devin-project');
  mkdirSync(home); mkdirSync(project);
  const env = sanitizeEnv({ ...process.env, HOME: home, USERPROFILE: home,
    DEVIN_PROJECT_DIR: project, CLAUDE_CONFIG_DIR: join(root, 'claude'),
    MEMINDEX_DATA_DIR: join(root, 'memory'), MEMINDEX_ENV_FILE: join(root, 'memory', '.env'),
    MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: '1',
    MEMINDEX_RUNTIME: 'worker', MEMINDEX_TELEMETRY_ENABLED: 'false', MEMINDEX_WORKER_AUTOSTART: 'false',
  });
  return { root, project, run(payload: unknown, event = 'observation', setupSource = '') {
    const child = Bun.spawnSync([process.execPath, '--eval', `
      ${setupSource}
      const { hookCommand } = await import(${JSON.stringify(join(repoRoot, 'src/cli/hook-command.ts'))});
      process.exit(await hookCommand('devin', ${JSON.stringify(event)}));
    `], { cwd: root, env, stdin: Buffer.from(JSON.stringify(payload)), stdout: 'pipe', stderr: 'pipe', timeout: 15000 });
    const spool = join(root, 'memory', 'state', 'hook-spool');
    const entries = (existsSync(spool) ? readdirSync(spool) : []).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(join(spool, String(name)), 'utf8')));
    return { code: child.exitCode, output: child.stdout.toString(), stderr: child.stderr.toString(), entries };
  } };
}

describe('Devin lifecycle through the real hook pipeline', () => {
  it('spools mapped tool calls under Devin and DEVIN_PROJECT_DIR while the worker is down, deduplicating replay', () => {
    const f = fixture();
    const payload = { session_id: 'devin-session', hook_event_name: 'PostToolUse', tool_name: 'exec',
      tool_input: { command: 'pwd' }, tool_response: { success: true, output: 'ok' }, tool_use_id: 'exec:1#hash' };
    const first = f.run(payload);
    expect(first.code).toBe(0);
    expect(first.entries.map(entry => entry.payload)).toEqual([
      { contentSessionId: 'devin-session', platformSource: 'devin', cwd: f.project, toolName: 'Bash',
        toolInput: { command: 'pwd' }, toolResponse: { success: true, output: 'ok' }, toolUseId: 'exec:1#hash',
        nativeToolName: 'exec' },
    ]);
    expect(f.run(payload).entries).toHaveLength(1);
  });

  it.each(['SessionStart', 'PostCompaction'])('returns cached memory in the %s context envelope without a worker', hook_event_name => {
    const f = fixture();
    const result = f.run({ hook_event_name, session_id: 'devin-session' }, 'context', `
      const { mkdirSync, writeFileSync } = await import('node:fs');
      mkdirSync(process.env.MEMINDEX_DATA_DIR, { recursive: true });
      writeFileSync(process.env.MEMINDEX_DATA_DIR + '/settings.json', JSON.stringify({
        MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false', MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: 'false',
      }));
      const { getProjectContext } = await import(${JSON.stringify(join(repoRoot, 'src/utils/project-name.ts'))});
      const { contextCacheKeys, writeContextCache } = await import(${JSON.stringify(join(repoRoot, 'src/shared/context-cache.ts'))});
      writeContextCache(contextCacheKeys(getProjectContext(process.env.DEVIN_PROJECT_DIR).allProjects, 'devin', false), 'Earlier Devin decision: keep the migration reversible.', Date.now());
    `);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output).hookSpecificOutput).toEqual({ hookEventName: hook_event_name,
      additionalContext: 'Earlier Devin decision: keep the migration reversible.' });
  });

  it('sends prompts with the Devin source and project to the session handler boundary', () => {
    const f = fixture();
    const result = f.run({ session_id: 'devin-session', prompt: 'fix the login redirect' }, 'session-init', `
      const { mock } = await import('bun:test');
      const utils = await import(${JSON.stringify(join(repoRoot, 'src/shared/worker-utils.ts'))});
      mock.module(${JSON.stringify(join(repoRoot, 'src/shared/worker-utils.ts'))}, () => ({ ...utils,
        executeWithWorkerFallback: async (route, method, body) => {
          if (route === '/api/sessions/init') {
            const { writeFileSync } = await import('node:fs');
            writeFileSync(${JSON.stringify(join(f.root, 'prompt.json'))}, JSON.stringify({ route, method, body }));
            return { sessionDbId: 1, promptNumber: 1 };
          }
          return {};
        },
      }));
    `);
    expect(result.code).toBe(0);
    const request = JSON.parse(readFileSync(join(f.root, 'prompt.json'), 'utf8'));
    expect(request).toMatchObject({ route: '/api/sessions/init', method: 'POST', body: {
      contentSessionId: 'devin-session', project: 'devin-project', prompt: 'fix the login redirect',
      platformSource: 'devin', cwd: f.project,
    } });
  });

  it.each(['context', 'session-init', 'observation', 'summarize', 'session-end'])('fails open for %s with an unreachable worker', event => {
    const f = fixture();
    const result = f.run({ session_id: 'devin-session', prompt: 'fix the login redirect', tool_name: 'exec',
      tool_input: { command: 'pwd' }, tool_response: { success: false, error: 'failed' },
      last_assistant_message: 'Fixed the redirect.', prompt_id: 'prompt-1' }, event);
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain('Fatal error');
    if (event === 'summarize') expect(result.entries).toContainEqual(expect.objectContaining({ kind: 'summarize',
      payload: expect.objectContaining({ platformSource: 'devin', lastAssistantMessage: 'Fixed the redirect.', turnId: 'prompt-1' }) }));
  });
});
