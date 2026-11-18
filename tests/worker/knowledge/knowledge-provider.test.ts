import { beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove.js';

// Run module mocks in a child so other suites keep their real providers.
const fixture = String.raw`
  import { mock } from 'bun:test';
  import { writeFileSync } from 'node:fs';
  globalThis.fetch = async () => { throw new Error('Network calls are forbidden in this fixture'); };
  let sdkCalls = 0;
  mock.module('@anthropic-ai/claude-agent-sdk', () => ({ query: () => {
    sdkCalls++;
    throw new Error('Claude must not be used for a selected API provider');
  } }));
  const envManager = await import('./src/shared/EnvManager.ts');
  mock.module('./src/shared/EnvManager.ts', () => ({ ...envManager, buildIsolatedEnvWithFreshOAuth: async () => { throw new Error('Claude credentials must not be read'); } }));
  const claudeExecutable = await import('./src/shared/find-claude-executable.ts');
  mock.module('./src/shared/find-claude-executable.ts', () => ({ ...claudeExecutable, findClaudeExecutable: () => { throw new Error('Claude must not be started'); } }));
  const { KnowledgeAgent } = await import('./src/services/worker/knowledge/KnowledgeAgent.ts');
  const { OpenAICompatibleProvider } = await import('./src/services/worker/OpenAICompatibleProvider.ts');
  const { CorpusStore } = await import('./src/services/worker/knowledge/CorpusStore.ts');
  const { paths } = await import('./src/shared/paths.ts');
  const store = new CorpusStore();
  const outcomes = [];
  let selected = ''; let scenario = ''; let calls = [];
  const providers = Object.fromEntries(['gemini', 'openrouter', 'codex', 'openai-compatible'].map(name => [name, {
    queryText: async (history, signal) => {
      calls.push({ name, history, signalPassed: Boolean(signal) });
      if (name !== selected) throw new Error('Wrong provider');
      if (scenario === 'failure' || scenario === 'prime-failure') throw new Error('Provider unavailable');
      if (scenario === 'resume-text-failure') throw new Error('No conversation found with session ID: provider-error');
      if (scenario === 'aborted') { controller.abort(); throw controller.signal.reason; }
      if (scenario === 'empty') return { content: '   ' };
      return { content: name + ' answer' };
    },
  }]));
  let controller;
  const agent = new KnowledgeAgent(store, providers);
  for (selected of ['gemini', 'openrouter', 'codex', 'openai-compatible']) {
    process.env.MEMINDEX_PROVIDER = selected;
    writeFileSync(paths.settings(), JSON.stringify({ MEMINDEX_PROVIDER: selected }));
    for (scenario of ['success', 'failure', 'resume-text-failure', 'aborted', 'prime-failure', 'empty', 'missing-provider']) {
      controller = new AbortController(); calls = [];
      const corpus = {
        version: 1, name: selected, description: 'Cache design notes', created_at: '', updated_at: '', filter: {},
        stats: { observation_count: 1, token_estimate: 40, date_range: { earliest: '', latest: '' }, type_breakdown: { decision: 1 } },
        system_prompt: 'Use only the supplied notes.', session_id: null,
        observations: [{ id: 1, type: 'decision', title: 'Cache retention', subtitle: null,
          narrative: 'Keep the newest two usable versions.', facts: [], concepts: [], files_read: [], files_modified: [],
          project: 'fixture', created_at: '', created_at_epoch: 0 }],
      };
      let result; let error; let primed; let followup; let followupCalls; let savedHistory; let reprimedHistory;
      try {
        if (scenario === 'success' || scenario === 'prime-failure') primed = await agent.prime(corpus, { abortController: controller });
        else corpus.session_id = 'previous-session';
        const queryingAgent = scenario === 'missing-provider' ? new KnowledgeAgent(store) : agent;
        result = await queryingAgent.query(corpus, 'What is the cache policy?', { abortController: controller });
        if (scenario === 'success') {
          // A new agent simulates a worker restart; Q&A must come from disk.
          const restarted = new KnowledgeAgent(store, providers);
          followup = await restarted.query(store.read(selected), 'Expand your previous answer.', { abortController: controller });
          followupCalls = calls.slice();
          savedHistory = store.read(selected).api_history;
          await restarted.reprime(store.read(selected));
          reprimedHistory = store.read(selected).api_history;
          // Restore the original primed session for the failure scenarios below.
          store.write({ ...corpus, session_id: primed });
        }
      } catch (e) { error = String(e); }
      outcomes.push({ selected, scenario, result, error, primed, calls, followup, followupCalls, savedHistory, reprimedHistory, session: corpus.session_id, diskSession: store.read(selected)?.session_id });
    }
  }
  selected = 'openrouter'; scenario = 'success'; calls = [];
  process.env.MEMINDEX_PROVIDER = selected;
  writeFileSync(paths.settings(), JSON.stringify({ MEMINDEX_PROVIDER: selected }));
  const switchedCorpus = store.read('openai-compatible');
  const previousSession = switchedCorpus.session_id;
  const switchedAnswer = await agent.query(switchedCorpus, 'Use the newly selected provider.');
  outcomes.push({ scenario: 'provider-switch', previousSession, result: switchedAnswer, calls: calls.slice() });
  calls = [];
  for (let i = 0; i < 12; i++) await agent.query(switchedCorpus, 'Question ' + i);
  outcomes.push({ scenario: 'bounded-history', history: store.read(switchedCorpus.name).api_history, lastRequest: calls.at(-1) });
  // Exercise the shared text-query boundary without a database or a network.
  class FixtureProvider extends OpenAICompatibleProvider {
    providerName = 'Fixture'; syntheticIdPrefix = 'fixture'; forwardEmptyMessageResponse = true;
    getConfig() { return { apiKey: scenario === 'no-key' ? '' : 'test-key', model: 'fixture' }; }
    missingApiKeyError() { return new Error('Fixture key is missing'); }
    estimateTokens() { return 1; } buildLastUsage() { return null; }
    async query(history, config, signal) {
      if (scenario === 'transport-error') throw new Error('Fixture request failed');
      if (scenario === 'cancel-after-response') controller.abort();
      return { content: scenario === 'empty' ? '   ' : 'Fixture answer' };
    }
  }
  const boundary = new FixtureProvider({}, {});
  for (scenario of ['text-success', 'no-key', 'transport-error', 'empty', 'cancel-after-response']) {
    controller = new AbortController();
    let result; let error;
    try { result = await boundary.queryText([{ role: 'user', content: 'question' }], controller.signal); }
    catch (e) { error = String(e); }
    outcomes.push({ scenario, result, error });
  }
  console.log(JSON.stringify({ outcomes, sdkCalls }));
`;

describe('knowledge answers through the selected provider', () => {
  let report: { outcomes: any[]; sdkCalls: number };
  beforeAll(() => {
    const dir = mkdtempSync(join(tmpdir(), 'memindex-knowledge-provider-'));
    try {
      const run = Bun.spawnSync([process.execPath, '-e', fixture], {
        cwd: join(import.meta.dir, '../../..'),
        env: { ...process.env, HOME: join(dir, 'home'), MEMINDEX_DATA_DIR: join(dir, 'data'), CLAUDE_CONFIG_DIR: join(dir, 'config') },
        stdout: 'pipe', stderr: 'pipe',
      });
      if (run.exitCode !== 0) throw new Error(new TextDecoder().decode(run.stderr));
      report = JSON.parse(new TextDecoder().decode(run.stdout).trim().split('\n').at(-1)!);
    } finally { removeTree(dir, tmpdir()); }
  });

  for (const provider of ['gemini', 'openrouter', 'codex', 'openai-compatible']) {
    it(`primes and answers with ${provider}, passing the corpus, question and cancellation signal`, () => {
      const outcome = report.outcomes.find(o => o.selected === provider && o.scenario === 'success');
      expect(outcome.error).toBeUndefined();
      expect(outcome.result.answer).toBe(`${provider} answer`);
      expect(outcome.result.session_id).toBe(outcome.primed);
      expect(outcome.diskSession).toBe(outcome.primed);
      expect(outcome.calls).toHaveLength(4);
      const request = outcome.calls[1];
      expect(request.name).toBe(provider);
      expect(request.history[0].content).toContain('Use only the supplied notes.');
      expect(request.history[0].content).toContain('Cache design notes');
      expect(request.history[0].content).toContain('Keep the newest two usable versions.');
      expect(request.history.at(-1).content).toBe('What is the cache policy?');
      expect(request.signalPassed).toBe(true);
      expect(outcome.followup.session_id).toBe(outcome.primed);
      expect(outcome.followupCalls[2].history.slice(1)).toEqual([
        { role: 'user', content: 'What is the cache policy?' },
        { role: 'assistant', content: `${provider} answer` },
        { role: 'user', content: 'Expand your previous answer.' },
      ]);
      expect(outcome.savedHistory).toHaveLength(4);
      expect(outcome.reprimedHistory).toEqual([]);
      expect(report.sdkCalls).toBe(0);
    });

    it(`returns ${provider} failures without an answer, session rewrite or Claude retry`, () => {
      const success = report.outcomes.find(o => o.selected === provider && o.scenario === 'success');
      for (const scenario of ['failure', 'resume-text-failure', 'aborted', 'prime-failure', 'empty', 'missing-provider']) {
        const outcome = report.outcomes.find(o => o.selected === provider && o.scenario === scenario);
        const detail = scenario === 'missing-provider' ? 'not configured'
          : scenario === 'empty' ? 'No answer received'
          : scenario === 'resume-text-failure' ? 'No conversation found'
          : scenario === 'aborted' ? 'aborted' : 'Provider unavailable';
        expect(outcome.error, scenario).toContain(provider);
        expect(outcome.error, scenario).toContain(detail);
        expect(outcome.result).toBeUndefined();
        expect(outcome.session).toBe(scenario === 'prime-failure' ? null : 'previous-session');
        expect(outcome.diskSession).toBe(success.primed);
        expect(outcome.calls).toHaveLength(scenario === 'missing-provider' ? 0 : 1);
      }
    });
  }

  it('changes API providers without reusing the previous provider conversation', () => {
    const outcome = report.outcomes.find(o => o.scenario === 'provider-switch');
    expect(outcome.result.answer).toBe('openrouter answer');
    expect(outcome.result.session_id).toStartWith('api:openrouter:');
    expect(outcome.result.session_id).not.toBe(outcome.previousSession);
    expect(outcome.calls).toHaveLength(1);
    expect(outcome.calls[0].history).toHaveLength(2);
    expect(outcome.calls[0].history[1].content).toBe('Use the newly selected provider.');
  });

  it('persists only ten question-and-answer pairs for API follow-ups', () => {
    const outcome = report.outcomes.find(o => o.scenario === 'bounded-history');
    expect(outcome.history).toHaveLength(20);
    expect(outcome.history[0]).toEqual({ role: 'user', content: 'Question 2' });
    expect(outcome.history.at(-1)).toEqual({ role: 'assistant', content: 'openrouter answer' });
    expect(outcome.lastRequest.history).toHaveLength(22);
    expect(outcome.lastRequest.history[1].content).toBe('Question 1');
    expect(outcome.lastRequest.history.at(-1).content).toBe('Question 11');
  });

  it('rejects missing keys, empty replies, transport failures and late cancellation at the provider boundary', () => {
    const success = report.outcomes.find(o => o.scenario === 'text-success');
    expect(success.result.content).toBe('Fixture answer');
    for (const scenario of ['no-key', 'transport-error', 'empty', 'cancel-after-response']) {
      const outcome = report.outcomes.find(o => o.scenario === scenario);
      expect(outcome.error, scenario).toBeDefined();
      expect(outcome.result).toBeUndefined();
    }
  });
});
