import { afterEach, describe, expect, it, mock } from 'bun:test';
import { CodexProvider } from '../../src/services/worker/CodexProvider.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import type { PendingMessage, PendingMessageWithId } from '../../src/services/worker-types.js';

const originalLoad = SettingsDefaultsManager.loadFromFile;
afterEach(() => { SettingsDefaultsManager.loadFromFile = originalLoad; });

function harness() {
  SettingsDefaultsManager.loadFromFile = (() => ({ ...SettingsDefaultsManager.getAllDefaults() })) as any;
  const manager = new SessionManager(null as any);
  const session: any = {
    sessionDbId: 1, contentSessionId: 'test', memorySessionId: 'test', project: 'test',
    abortController: new AbortController(), claimedMessageIds: [], earliestPendingTimestamp: null,
    conversationHistory: [], lastPromptNumber: 1, cumulativeInputTokens: 0, cumulativeOutputTokens: 0,
    consecutiveInvalidOutputs: 0, invalidOutputBatchKey: null, lastGeneratorSource: 'ingest',
  };
  (manager as any).sessions.set(1, session);
  const buffer = manager.getMessageBuffer();
  const db = {
    getSessionStore: () => ({
      storeObservations: mock(() => ({ observationIds: [], summaryId: null })),
      ensureMemorySessionIdRegistered: () => 'test',
    }),
    getChromaSync: () => null,
    getCloudSync: () => null,
  };
  const provider: any = new CodexProvider(db as any, manager);
  provider.conversationMaxChars = () => 1_000_000;
  provider.query = async () => ({ content: 'I looked at the file.' });
  const enqueue = (message: Partial<PendingMessage> = {}) => buffer.enqueue(1, {
    type: 'observation', tool_name: 'Read', tool_input: { path: 'file' }, tool_response: 'data', prompt_number: 1, ...message,
  });
  const attempt = async () => {
    session.abortController = new AbortController();
    session.abortReason = undefined;
    await manager.resetProcessingToPending(1);
    const head = manager.claimNextObservation(1, () => true)! as PendingMessageWithId;
    session.lastGeneratorSource = 'ingest';
    await provider.processObservationMessage(session, head, undefined, { model: '', apiKey: 'x' }, head._originalTimestamp, undefined);
    return session.abortReason as string | undefined;
  };
  return { buffer, enqueue, attempt };
}

describe('a growing Codex batch keeps its one retry', () => {
  it('drops the batch on its second rejection even though it grew in between', async () => {
    const h = harness();
    h.enqueue();
    expect(await h.attempt()).toMatch(/^output_retry:/);

    h.enqueue();
    expect(await h.attempt()).toBeUndefined();
    expect(h.buffer.getPendingCount(1)).toBe(0);
  });
});
