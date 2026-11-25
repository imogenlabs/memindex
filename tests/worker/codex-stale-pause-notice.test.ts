import { afterEach, expect, it, mock } from 'bun:test';
import { getQuotaCooldown, recordQuotaExhausted, resetQuotaCooldownsForTesting } from '../../src/shared/quota-cooldown.js';
import { observerHealthWarning } from '../../src/services/context/ContextBuilder.js';
import { recordObserverSuccess } from '../../src/shared/observer-health.js';
import { processAgentResponse } from '../../src/services/worker/agents/ResponseProcessor.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import type { ActiveSession } from '../../src/services/worker-types.js';

const provider = process.env.MEMINDEX_PROVIDER;
const providerBySource = process.env.MEMINDEX_PROVIDER_BY_SOURCE;
afterEach(() => {
  resetQuotaCooldownsForTesting();
  if (provider === undefined) delete process.env.MEMINDEX_PROVIDER;
  else process.env.MEMINDEX_PROVIDER = provider;
  if (providerBySource === undefined) delete process.env.MEMINDEX_PROVIDER_BY_SOURCE;
  else process.env.MEMINDEX_PROVIDER_BY_SOURCE = providerBySource;
});

async function storeWithCodex(bySource: boolean) {
  // An earlier file in the same process can leave observer failures behind; they outrank the pause notice.
  recordObserverSuccess();
  resetQuotaCooldownsForTesting();
  delete process.env.MEMINDEX_PROVIDER_BY_SOURCE;
  process.env.MEMINDEX_PROVIDER = 'claude';
  recordQuotaExhausted('claude', 'weekly allowance exhausted', 'weekly');
  expect(observerHealthWarning()).toContain('paused');
  const held = getQuotaCooldown('claude');

  if (bySource) process.env.MEMINDEX_PROVIDER_BY_SOURCE = JSON.stringify({ codex: 'codex' });
  else process.env.MEMINDEX_PROVIDER = 'codex';
  ModeManager.getInstance().loadMode('code');
  const store = mock(() => ({ observationIds: [1], summaryId: null, createdAtEpoch: 1 }));
  const db = { getSessionStore: () => ({ storeObservations: store,
    ensureMemorySessionIdRegistered: () => 'codex-notice-test' }),
    getChromaSync: () => null, getCloudSync: () => null };
  const manager = { getClaimedMessages: () => [], confirmClaimedMessages: mock(async () => 1) };
  const session = { sessionDbId: 914, contentSessionId: 'codex-notice-test', memorySessionId: 'codex-notice-test',
    project: 'test', platformSource: 'codex', userPrompt: 'Remember the change',
    abortController: new AbortController(), generatorPromise: null, lastPromptNumber: 1,
    startTime: Date.now(), cumulativeInputTokens: 0, cumulativeOutputTokens: 0,
    earliestPendingTimestamp: 1, claimedMessageIds: [1], conversationHistory: [], currentProvider: 'codex',
    consecutiveRestarts: 0, consecutiveInvalidOutputs: 0, consecutiveContextOverflows: 0,
    lastGeneratorActivity: Date.now() } as ActiveSession;
  const observation = `<observation><type>bugfix</type><title>Fresh capture notice</title>
    <subtitle>Codex stored memory</subtitle><narrative>The selected provider is serving.</narrative>
    <facts><fact>The earlier Claude cooldown remains in force.</fact></facts>
    <concepts><concept>problem-solution</concept></concepts>
    <files_read></files_read><files_modified></files_modified></observation>`;
  await processAgentResponse(observation, session, db as any, manager as any, undefined, 0, 1, 'Codex');
  expect(store).toHaveBeenCalledTimes(1);
  expect(observerHealthWarning()).toBe('');
  expect(getQuotaCooldown('claude')).toBe(held);
}

it('drops a stale Claude pause notice after Codex stores memory while preserving the Claude breaker', () => storeWithCodex(false));
it('drops the stale pause when Codex is selected for the session source', () => storeWithCodex(true));
