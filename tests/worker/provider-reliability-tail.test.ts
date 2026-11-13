import { describe, expect, it } from 'bun:test';
import { classifyCodexError } from '../../src/services/worker/CodexProvider.js';
import { classifyClaudeError } from '../../src/services/worker/ClaudeProvider.js';

const exit = (oldLine: string, recent: string[] = Array.from({ length: 8 }, (_, i) => `transport progress ${i}`)) =>
  new Error(`Codex app-server exited with code 1 signal null\n${oldLine}\n${recent.join('\n')}`);

describe('Codex exit stderr classification', () => {
  it.each(['401 Unauthorized', 'usage limit exceeded', 'command not found', 'rate limit 429', 'context window exceeded', 'unexpected argument'])('ignores old refusal text: %s', oldLine => {
    expect(classifyCodexError(exit(oldLine)).kind).toBe('transient');
  });

  it('reads a multiline refusal in the recent exit report', () => {
    expect(classifyCodexError(exit('transport connected', [
      'error: unexpected argument --old-flag', '', 'tip: use --help', '', 'Usage: codex app-server', '', 'For more information, try --help.',
    ])).kind).toBe('setup_required');
  });

  it('keeps structured refusal information ahead of stderr text', () => {
    const cause = Object.assign(exit('transport connected'), { codexErrorInfo: 'unauthorized' });
    expect(classifyCodexError(cause).kind).toBe('auth_invalid');
  });

  it('treats a worker recycle as transient even if the tail names an auth refusal', () => {
    expect(classifyCodexError(new Error('Codex app-server exited with code null signal SIGTERM\n401 Unauthorized')).kind).toBe('transient');
  });

  it('redacts adjacent bearer credentials from classified messages', () => {
    const classified = classifyCodexError(new Error('401 Unauthorized Authorization: Bearer secret-test-token'));
    expect(classified.kind).toBe('auth_invalid');
    expect(classified.message).not.toContain('secret-test-token');
  });
});

describe('Claude model refusal classification', () => {
  it.each([
    'unrecognized_model: unavailable',
    "Claude Code returned an error result: There's an issue with the selected model (missing). It may not exist or you may not have access to it.",
  ])('reports a model outage for %s', message => {
    const classified = classifyClaudeError(new Error(message));
    expect(classified.kind).toBe('unrecoverable');
    expect(classified.code).toBe('model_unavailable');
    expect(classified.action).toContain('MEMINDEX_MODEL');
  });
});

describe('observer response deadline', () => {
  it('has a response deadline independent from a lowered drain idle timeout', async () => {
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { mock } from 'bun:test';
      const buffer = await import('./src/services/worker/SessionMessageBuffer.ts');
      mock.module('./src/services/worker/SessionMessageBuffer.ts', () => ({ ...buffer, IDLE_TIMEOUT_MS: 17 }));
      const { ClaudeProvider } = await import('./src/services/worker/ClaudeProvider.ts');
      const provider = Object.create(ClaudeProvider.prototype);
      console.log(provider.responseStallMs());
    `], { cwd: process.cwd(), env: process.env, stdout: 'pipe', stderr: 'pipe', timeout: 15_000 });
    expect(child.exitCode, new TextDecoder().decode(child.stderr)).toBe(0);
    expect(Number(new TextDecoder().decode(child.stdout).trim().split('\n').at(-1))).toBe(180_000);
  });
});

describe('OpenAI-compatible textual error envelope status', () => {
  it.each([
    [{ code: 'bad_gateway', message: 'gateway failed (HTTP 503)' }, 'transient'],
    [{ code: 'bad_gateway', message: 'one: refused (HTTP 401); two: busy (HTTP 503)' }, 'transient'],
    [{ code: 'server_error', message: 'busy (HTTP 429)' }, 'rate_limit'],
    [{ code: 'gateway_timeout', message: 'gateway unavailable' }, 'transient'],
  ])('classifies a retryable envelope carried in HTTP 200', async (envelope, kind) => {
    const { classifyOpenAICompatError } = await import('../../src/services/worker/OpenAICompatProvider.js');
    const error = classifyOpenAICompatError({ status: 200, bodyText: JSON.stringify({ error: envelope }), cause: new Error('gateway error') });
    expect(error.kind).toBe(kind);
  });

  it('keeps a billed output parsing failure from becoming a retryable server failure', async () => {
    const { classifyOpenAICompatError } = await import('../../src/services/worker/OpenAICompatProvider.js');
    const error = classifyOpenAICompatError({ status: 200, bodyText: JSON.stringify({ error: {
      code: 'bad_gateway', message: 'Unable to get json response (HTTP 503)',
    } }), cause: new Error('gateway output failure') });
    expect(error.paidSendOutcome).toBe('output_failure');
  });
});

describe('Codex stderr auth diagnosis', () => {
  it('marks an exit-text diagnosis and tells the user to check the login', async () => {
    const error = classifyCodexError(new Error('Codex app-server exited with code 1 signal null: 401 Unauthorized'));
    expect(error.code).toBe('codex_auth_from_exit_text');
    const { renderObserverHealthWarning } = await import('../../src/shared/observer-health.js');
    const warning = renderObserverHealthWarning({
      consecutiveFailures: 3, failingSinceAt: 1000, lastErrorAt: 1000,
      lastErrorMessage: error.message, lastErrorKind: error.kind, lastErrorCode: error.code,
      lastErrorProvider: 'codex', lastSuccessAt: null, quotaCooldown: null,
    }, 2000);
    expect(warning).toContain('codex login status');
    expect(warning).toContain('not a reply from the provider');
    expect(warning).not.toContain('credentials have been refused');
  });
});

describe('Claude spent-credit refusal', () => {
  it.each([
    Object.assign(new Error('API Error: 400 credit balance is too low'), { status: 400 }),
    Object.assign(new Error('invalid request'), { status: 400, body: { error: { message: 'Your credit balance is too low to access the API' } } }),
  ])('classifies spent credits as quota exhaustion before a generic bad request', error => {
    expect(classifyClaudeError(error).kind).toBe('quota_exhausted');
  });
});
