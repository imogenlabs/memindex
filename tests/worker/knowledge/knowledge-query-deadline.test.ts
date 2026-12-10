import { beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

// Isolate SDK mocks and the corpus store from other suites and host credentials.
const fixture = String.raw`
  import { jest, mock } from 'bun:test';
  import { setImmediate as nextTurn } from 'node:timers/promises';
  let scenario = '';
  let calls = [];
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  mock.module('@anthropic-ai/claude-agent-sdk', () => ({ query: ({ options }) => {
    const call = { resume: options.resume ?? null, aborted: false };
    calls.push(call);
    options.abortController?.signal.addEventListener('abort', () => { call.aborted = true; }, { once: true });
    return (async function* () {
      if (scenario.startsWith('reprime') && options.resume === 'old-session') {
        await pause(40);
        yield { type: 'result', subtype: 'error_during_execution', is_error: true,
          errors: ['No conversation found with session ID: old-session'] };
        return;
      }
      if (scenario === 'reprime-retry' && !options.resume) {
        await pause(40);
        yield { type: 'result', subtype: 'success', session_id: 'primed-session' };
        return;
      }
      if (scenario === 'silent-success') {
        await pause(90);
        yield { type: 'assistant', message: { content: [{ type: 'text', text: 'Complete answer' }] } };
        yield { type: 'result', subtype: 'success', session_id: 'answer-session' };
        return;
      }
      if (scenario === 'chatty') {
        while (true) {
          yield { type: 'system', session_id: 'old-session' };
          await pause(15);
        }
      }
      await new Promise(() => {});
    })();
  } }));
  mock.module('./src/shared/find-claude-executable.ts', () => ({
    findClaudeExecutable: () => scenario === 'lookup' || scenario === 'setup-abort'
      ? new Promise(() => {}) : Promise.resolve('/fixture/claude'),
    isClaudeExecutableUnspawnable: () => false,
  }));
  mock.module('./src/shared/EnvManager.ts', () => ({
    buildIsolatedEnvWithFreshOAuth: () => scenario === 'oauth'
      ? new Promise(() => {}) : Promise.resolve({ PATH: process.env.PATH }),
  }));
  const { KnowledgeAgent } = await import('./src/services/worker/knowledge/KnowledgeAgent.ts');
  const { CorpusStore } = await import('./src/services/worker/knowledge/CorpusStore.ts');
  const store = new CorpusStore();
  const agent = new KnowledgeAgent(store, {}, { absoluteCapMs: 150 });
  // Advance the deadline clock only after asynchronous setup has had a turn.
  // Runner scheduling must not consume the retry's remaining SDK allowance.
  jest.useFakeTimers({ now: 1_700_000_000_000 });
  const outcomes = [];
  for (scenario of ['query', 'prime', 'chatty', 'silent-success', 'reprime-prime', 'reprime-retry', 'caller-abort', 'lookup', 'oauth', 'setup-abort']) {
    calls = [];
    const corpus = { version: 1, name: scenario, description: '', created_at: '', updated_at: '', filter: {},
      stats: { observation_count: 0, token_estimate: 0, date_range: { earliest: '', latest: '' }, type_breakdown: {} },
      system_prompt: 'Use these notes', observations: [], session_id: scenario === 'prime' || scenario === 'oauth' ? null : 'old-session' };
    store.write(corpus);
    const controller = new AbortController();
    const reason = new Error('caller disconnected');
    if (scenario === 'caller-abort' || scenario === 'setup-abort') setTimeout(() => controller.abort(reason), 20);
    const started = Date.now();
    const call = scenario === 'prime' || scenario === 'oauth'
      ? agent.prime(corpus, { abortController: controller })
      : agent.query(corpus, 'Question?', { abortController: controller });
    let guard;
    const pending = Promise.race([
      call.then(result => ({ state: 'success', result }), error => ({ state: 'error', code: error.code,
        status: error.statusCode, callerReason: error === reason })),
      new Promise(resolve => { guard = setTimeout(() => resolve({ state: 'hung' }), 450); }),
    ]);
    let settled = false;
    void pending.then(() => { settled = true; });
    while (!settled) {
      await nextTurn();
      jest.advanceTimersByTime(1);
    }
    const outcome = await pending;
    clearTimeout(guard);
    outcomes.push({ scenario, ...outcome, elapsed: Date.now() - started, calls: calls.slice(),
      callerAborted: controller.signal.aborted, memorySession: corpus.session_id, diskSession: store.read(corpus.name).session_id });
  }
  jest.useRealTimers();
  console.log(JSON.stringify(outcomes));
  process.exit(0);
`;

describe('knowledge call deadlines', () => {
  let outcomes: any[];
  beforeAll(() => {
    const dir = mkdtempSync(join(tmpdir(), 'memindex-knowledge-deadline-'));
    try {
      const run = Bun.spawnSync([process.execPath, '-e', fixture], {
        cwd: join(import.meta.dir, '../../..'),
        env: { ...process.env, HOME: join(dir, 'home'), MEMINDEX_DATA_DIR: join(dir, 'data'),
          CLAUDE_CONFIG_DIR: join(dir, 'config'), MEMINDEX_PROVIDER: 'claude' },
        stdout: 'pipe', stderr: 'pipe',
      });
      if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
      outcomes = JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);
    } finally { removeTree(dir, tmpdir()); }
  });

  for (const [scenario, code] of [
    ['query', 'KNOWLEDGE_QUERY_TIMEOUT'], ['prime', 'KNOWLEDGE_PRIME_TIMEOUT'],
    ['chatty', 'KNOWLEDGE_QUERY_TIMEOUT'], ['reprime-prime', 'KNOWLEDGE_PRIME_TIMEOUT'],
    ['reprime-retry', 'KNOWLEDGE_QUERY_TIMEOUT'], ['lookup', 'KNOWLEDGE_QUERY_TIMEOUT'],
    ['oauth', 'KNOWLEDGE_PRIME_TIMEOUT'],
  ]) {
    it(`bounds ${scenario} without saving an incomplete session`, () => {
      const outcome = outcomes.find(entry => entry.scenario === scenario);
      expect(outcome.state).toBe('error');
      expect(outcome.status).toBe(504);
      expect(outcome.code).toBe(code);
      expect(outcome.callerAborted).toBe(false);
      const expectedSession = scenario === 'reprime-retry' ? 'primed-session'
        : scenario === 'prime' || scenario === 'oauth' ? null : 'old-session';
      expect(outcome.memorySession).toBe(expectedSession);
      expect(outcome.diskSession).toBe(expectedSession);
      if (scenario === 'lookup' || scenario === 'oauth') expect(outcome.calls).toHaveLength(0);
      else expect(outcome.calls.at(-1).aborted).toBe(true);
      if (scenario === 'reprime-retry') {
        expect(outcome.calls.map((call: any) => call.resume)).toEqual(['old-session', null, 'primed-session']);
      }
      if (scenario.startsWith('reprime')) expect(outcome.elapsed).toBeLessThan(220);
    });
  }

  for (const scenario of ['caller-abort', 'setup-abort']) {
    it(`settles ${scenario} with the caller's original reason`, () => {
      const outcome = outcomes.find(entry => entry.scenario === scenario);
      expect(outcome.state).toBe('error');
      expect(outcome.callerReason).toBe(true);
      expect(outcome.diskSession).toBe('old-session');
      if (scenario === 'caller-abort') expect(outcome.calls[0].aborted).toBe(true);
      else expect(outcome.calls).toHaveLength(0);
    });
  }

  it('allows a silent SDK response that finishes inside the absolute cap', () => {
    const outcome = outcomes.find(entry => entry.scenario === 'silent-success');
    expect(outcome.state).toBe('success');
    expect(outcome.result).toEqual({ answer: 'Complete answer', session_id: 'answer-session' });
    expect(outcome.diskSession).toBe('answer-session');
    expect(outcome.calls[0].aborted).toBe(false);
  });
});
