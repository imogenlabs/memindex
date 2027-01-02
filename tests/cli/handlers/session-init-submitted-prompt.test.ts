import { afterEach, describe, expect, it } from 'bun:test';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  sessionInitHandler,
  setSessionInitDependenciesForTesting,
} from '../../../src/cli/handlers/session-init.js';
import { normalizeSubmittedPrompt } from '../../../src/cli/adapters/claude-code.js';

describe('normalizeSubmittedPrompt', () => {
  it('reports absence when the host does not send the field', () => {
    expect(normalizeSubmittedPrompt({ prompt: 'hello' })).toBeUndefined();
  });

  it('returns the submitted text when the host sends it', () => {
    expect(normalizeSubmittedPrompt({ prompt: '', submitted_prompt: 'ok commit and push' })).toBe('ok commit and push');
  });

  it('reports "not a user turn" when the host sends the field without text', () => {
    expect(normalizeSubmittedPrompt({ prompt: '', submitted_prompt: '' })).toBeNull();
    expect(normalizeSubmittedPrompt({ prompt: '', submitted_prompt: '   ' })).toBeNull();
    expect(normalizeSubmittedPrompt({ prompt: '', submitted_prompt: null })).toBeNull();
  });

  it('reports absence for a payload that is not an object', () => {
    expect(normalizeSubmittedPrompt(undefined)).toBeUndefined();
    expect(normalizeSubmittedPrompt(null)).toBeUndefined();
  });
});

describe('sessionInitHandler host-submitted prompt', () => {
  const cwd = join(tmpdir(), 'memindex-qwen-session-init-test');

  interface WorkerCall { apiPath: string; method: string; body: Record<string, unknown> }

  function install(workerCalls: WorkerCall[]): void {
    setSessionInitDependenciesForTesting({
      shouldTrackProject: () => true,
      loadFromFileOnce: () => ({ MEMINDEX_SEMANTIC_INJECT: 'false' }),
      resolveRuntimeContext: () => ({ runtime: 'worker' }),
      isWorkerFallback: () => false,
      executeWithWorkerFallback: async (apiPath: string, method: string, body: unknown) => {
        workerCalls.push({ apiPath, method, body: body as Record<string, unknown> });
        return { sessionDbId: 42, promptNumber: 7 };
      },
    });
  }

  afterEach(() => {
    setSessionInitDependenciesForTesting();
  });

  it('stores no prompt at all when the host says the send was not user-submitted', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    const result = await sessionInitHandler.execute({
      sessionId: 'qwen-continuation-send',
      cwd,
      platform: 'claude-code',
      prompt: '',
      submittedPrompt: null,
    });

    expect(result.continue).toBe(true);
    expect(result.suppressOutput).toBe(true);
    expect(workerCalls).toEqual([]);
  });

  it('sends only the typed message when T3 Code wrapped the host-submitted text', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);
    const wrapped = '<t3_code_instructions>\nUse the browser.\n</t3_code_instructions>\n\n<user_request>\nFix the login page.\n</user_request>';

    await sessionInitHandler.execute({ sessionId: 't3-antigravity', cwd, platform: 'antigravity-cli', prompt: wrapped, submittedPrompt: wrapped });

    expect(workerCalls[0]!.body.prompt).toBe('Fix the login page.');
  });

  it('prefers the host-submitted text over the event prompt', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    await sessionInitHandler.execute({
      sessionId: 'qwen-real-submission',
      cwd,
      platform: 'claude-code',
      prompt: '<tool_result>ok commit and push</tool_result>',
      submittedPrompt: 'ok commit and push',
    });

    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0].apiPath).toBe('/api/sessions/init');
    expect(workerCalls[0].body.prompt).toBe('ok commit and push');
    expect(workerCalls[0].body.prompt).not.toContain('tool_result');
  });

  it('still stores the media placeholder when the host sends no field at all', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    await sessionInitHandler.execute({
      sessionId: 'image-only-submission',
      cwd,
      platform: 'claude-code',
      prompt: '',
    });

    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0].body.prompt).toBe('[media prompt]');
  });

  it('leaves an ordinary text submission untouched', async () => {
    const workerCalls: WorkerCall[] = [];
    install(workerCalls);

    await sessionInitHandler.execute({
      sessionId: 'plain-text-submission',
      cwd,
      platform: 'claude-code',
      prompt: 'please review the diff',
    });

    expect(workerCalls).toHaveLength(1);
    expect(workerCalls[0].body.prompt).toBe('please review the diff');
  });
});
