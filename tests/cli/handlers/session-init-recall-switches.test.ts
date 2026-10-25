import { describe, expect, it } from 'bun:test';

function run(settings: Record<string, string>, env: Record<string, string>): { stderr: string; exitCode: number; stdout: string } {
  const script = `
    const calls = [];
    const { sessionInitHandler, setSessionInitDependenciesForTesting } = await import('./src/cli/handlers/session-init.ts');
    setSessionInitDependenciesForTesting({
      loadFromFileOnce: () => ({ MEMINDEX_EXCLUDED_PROJECTS: '', MEMINDEX_RUNTIME: 'worker', MEMINDEX_SEMANTIC_INJECT_LIMIT: '5', MEMINDEX_SEMANTIC_INJECT_FORMAT: 'narrative', ...${JSON.stringify(settings)} }),
      resolveRuntimeContext: () => ({ runtime: 'worker' }),
      shouldTrackProject: () => true,
      getSessionInitRequestTimeoutMs: () => 12000,
      readHookEnvironment: () => ({ ...process.env, ...${JSON.stringify(env)} }),
      executeWithWorkerFallback: async (apiPath) => {
        calls.push(apiPath);
        if (apiPath === '/api/context/semantic') return { context: 'REMEMBERED', count: 1 };
        return { sessionDbId: 7, promptNumber: 1 };
      },
      isWorkerFallback: () => false,
    });
    const out = await sessionInitHandler.execute({ sessionId: 's1', cwd: process.cwd(), platform: 'claude-code', prompt: 'What does Morgan do when the Friday vendor call comes up?' });
    console.log(JSON.stringify({ calls, ctx: out.hookSpecificOutput?.additionalContext ?? '' }));
  `;
  const clean: Record<string, string | undefined> = { ...process.env };
  delete clean.MEMINDEX_INTERNAL;
  delete clean.MEMINDEX_READ_ONLY;
  const result = Bun.spawnSync({ cmd: [process.execPath, '--eval', script], cwd: process.cwd(), env: clean as any, stdout: 'pipe', stderr: 'pipe' });
  return { stderr: new TextDecoder().decode(result.stderr), exitCode: result.exitCode ?? 1, stdout: new TextDecoder().decode(result.stdout) };
}

function parse(stdout: string): { calls: string[]; ctx: string } {
  return JSON.parse(stdout.trim().split('\n').pop()!);
}

describe('sessionInitHandler recall switches', () => {
  it('read-only recall injects memory and writes nothing', () => {
    const r = run({ MEMINDEX_SEMANTIC_INJECT: 'true' }, { MEMINDEX_READ_ONLY: '1' });
    expect(r.exitCode).toBe(0);
    const out = parse(r.stdout);
    expect(out.calls).toEqual(['/api/context/semantic']);
    expect(out.ctx).toBe('REMEMBERED');
  });

  it('auto means on in personal mode', () => {
    const out = parse(run({ MEMINDEX_SEMANTIC_INJECT: 'auto', MEMINDEX_MODE: 'personal' }, {}).stdout);
    expect(out.calls).toContain('/api/context/semantic');
    expect(out.ctx).toBe('REMEMBERED');
  });

  it('auto means off in code mode', () => {
    const out = parse(run({ MEMINDEX_SEMANTIC_INJECT: 'auto', MEMINDEX_MODE: 'code' }, {}).stdout);
    expect(out.calls).not.toContain('/api/context/semantic');
    expect(out.ctx).toBe('');
  });

  it('explicit false stays off in personal mode', () => {
    const out = parse(run({ MEMINDEX_SEMANTIC_INJECT: 'false', MEMINDEX_MODE: 'personal' }, {}).stdout);
    expect(out.calls).not.toContain('/api/context/semantic');
  });
});
