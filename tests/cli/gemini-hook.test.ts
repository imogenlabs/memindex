// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitizeEnv } from '../../src/supervisor/env-sanitizer.js';
import { hookSpoolKeyFor } from '../../src/shared/hook-spool.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const repo = join(import.meta.dir, '../..');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) removeTree(root, tmpdir()); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'memindex-gemini-hook-'));
  roots.push(root);
  const home = join(root, 'home');
  const project = join(root, 'project');
  const data = join(root, 'memory');
  for (const directory of [home, project, data]) mkdirSync(directory);
  writeFileSync(join(project, '.git'), 'gitdir: nonexistent-fixture-boundary\n');
  const env = sanitizeEnv({ PATH: process.env.PATH, TMPDIR: process.env.TMPDIR,
    HOME: home, USERPROFILE: home, GEMINI_CLI_HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'),
    XDG_CONFIG_HOME: join(home, '.config'), MEMINDEX_DATA_DIR: data, MEMINDEX_ENV_FILE: join(data, '.env'),
    MEMINDEX_WORKER_HOST: '127.0.0.1', MEMINDEX_WORKER_PORT: '1', MEMINDEX_WORKER_AUTOSTART: 'false',
    MEMINDEX_RUNTIME: 'worker', MEMINDEX_TELEMETRY_ENABLED: 'false', MEMINDEX_TELEMETRY: '0',
    MEMINDEX_PROJECT_NAME_SOURCE: 'path', MEMINDEX_SEMANTIC_INJECT: 'false',
  });
  return { root, project, data, run(event: string, payload: Record<string, unknown>, setup = '', entrypoint = false) {
    const started = performance.now();
    const child = Bun.spawnSync([process.execPath, '--eval', `
      ${setup}
      ${entrypoint ? `process.argv = [process.execPath, ${JSON.stringify(join(repo, 'src/cli/hook-runner.ts'))}, 'hook', 'gemini', ${JSON.stringify(event)}];
      await import(${JSON.stringify(join(repo, 'src/cli/hook-runner.ts'))});` : `const { hookCommand } = await import(${JSON.stringify(join(repo, 'src/cli/hook-command.ts'))});
      process.exit(await hookCommand('gemini', ${JSON.stringify(event)}));`}
    `], { cwd: project, env, stdin: Buffer.from(JSON.stringify({ session_id: 'gemini-session', cwd: project, ...payload })),
      stdout: 'pipe', stderr: 'pipe', timeout: 20_000 });
    const spool = join(data, 'state/hook-spool');
    const entries = (existsSync(spool) ? readdirSync(spool) : []).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(join(spool, name), 'utf8')));
    return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString(),
      elapsed: performance.now() - started, entries };
  } };
}

describe('Gemini native lifecycle through the common capture pipeline', () => {
  it('records the prompt under its project and gemini platform at the worker boundary', () => {
    const f = fixture();
    const target = join(f.root, 'prompt.json');
    const result = f.run('session-init', { hook_event_name: 'BeforeAgent', prompt: 'Read the migration instruction.' }, `
      const { setSessionInitDependenciesForTesting } = await import(${JSON.stringify(join(repo, 'src/cli/handlers/session-init.ts'))});
      setSessionInitDependenciesForTesting({
        executeWithWorkerFallback: async (route, method, body) => {
          if (route === '/api/sessions/init') (await import('node:fs')).writeFileSync(${JSON.stringify(target)}, JSON.stringify(body));
          return { sessionDbId: 1, promptNumber: 1 };
        },
      });
    `);
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({ contentSessionId: 'gemini-session',
      project: 'project', cwd: f.project, platformSource: 'gemini', prompt: 'Read the migration instruction.' });
  });

  it('spools each native tool result and the final response with the same session identity', () => {
    const f = fixture();
    const payload = { hook_event_name: 'AfterTool', tool_name: 'read_file', tool_input: { file_path: 'fixture.txt' },
      tool_response: { llmContent: 'Keep migrations reversible.' } };
    expect(f.run('observation', payload).code).toBe(0);
    const calls = f.run('observation', payload);
    expect(calls.code, calls.stderr).toBe(0);
    expect(calls.entries.filter(entry => entry.kind === 'observation')).toHaveLength(2);
    expect(calls.entries.every(entry => entry.payload.platformSource === 'gemini')).toBe(true);
    expect(calls.entries[0].payload).toMatchObject({ contentSessionId: 'gemini-session', cwd: f.project,
      toolName: 'Read', toolInput: { file_path: 'fixture.txt' }, toolResponse: { llmContent: 'Keep migrations reversible.' } });
    const summary = f.run('summarize', { hook_event_name: 'AfterAgent', prompt_response: 'Read the migration instruction.' });
    expect(summary.code, summary.stderr).toBe(0);
    expect(summary.entries.find(entry => entry.kind === 'summarize')?.payload).toMatchObject({
      contentSessionId: 'gemini-session', platformSource: 'gemini', lastAssistantMessage: 'Read the migration instruction.' });
    const end = f.run('session-end', { hook_event_name: 'SessionEnd', reason: 'exit' });
    expect(end.entries.find(entry => entry.kind === 'session_end')?.payload).toEqual({ contentSessionId: 'gemini-session', platformSource: 'gemini' });
  });

  it.each(['context', 'session-init', 'observation', 'summarize', 'session-end'])('fails open within the installed timeout without a worker: %s', event => {
    const f = fixture();
    const result = f.run(event, { prompt: 'Harmless prompt', tool_name: 'read_file', tool_input: { file_path: 'fixture.txt' },
      tool_response: { llmContent: 'fixture' }, prompt_response: 'Finished.' });
    expect(result.code, result.stderr).toBe(0);
    expect(result.elapsed).toBeLessThan(30_000);
    const output = result.stdout.trim() ? JSON.parse(result.stdout) : {};
    expect(output.decision).toBeUndefined();
    expect(output.continue).toBeUndefined();
  }, 25_000);

  it('filters recursive memory results and rejects missing session identity without capturing', () => {
    const f = fixture();
    const recall = f.run('observation', { tool_name: 'mcp_memindex_memory_search', tool_input: { query: 'x' }, tool_response: { llmContent: 'saved' } });
    expect(recall.entries).toEqual([]);
    const invalid = f.run('observation', { session_id: '', tool_name: 'read_file', tool_input: { file_path: 'fixture.txt' }, tool_response: 'x' });
    expect(invalid.code).toBe(0);
    expect(invalid.entries).toEqual([]);
  });
});


describe('Gemini independent live delivery', () => {
  it('gives identical final answers distinct durable summary jobs', () => {
    const f = fixture();
    const payload = { hook_event_name: 'AfterAgent', prompt_response: 'Done.' };
    expect(f.run('summarize', payload).code).toBe(0);
    const result = f.run('summarize', payload);
    const summaries = result.entries.filter(entry => entry.kind === 'summarize');
    expect(summaries).toHaveLength(2);
    expect(new Set(summaries.map(entry => hookSpoolKeyFor('summarize', entry.payload))).size).toBe(2);
  });

  it('keeps the native Gemini hook active when the Claude plugin is disabled', () => {
    const f = fixture();
    const result = f.run('observation', { hook_event_name: 'AfterTool', tool_name: 'read_file',
      tool_input: { file_path: 'fixture.txt' }, tool_response: { llmContent: 'fixture' } }, `
      const { mkdirSync, writeFileSync } = await import('node:fs');
      mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
      writeFileSync(process.env.CLAUDE_CONFIG_DIR + '/settings.json', JSON.stringify({ enabledPlugins: { 'memindex@memindex': false } }));
    `, true);
    expect(result.code, result.stderr).toBe(0);
    expect(result.entries.filter(entry => entry.kind === 'observation')).toHaveLength(1);
  });
});
