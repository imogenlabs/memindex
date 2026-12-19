import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { buildObserverSystemPrompt, buildSummaryPrompt } from '../../src/sdk/prompts.js';
import type { ModeConfig } from '../../src/services/domain/types.js';
import type { ActiveSession, SDKUserMessage } from '../../src/services/worker-types.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import type { SessionManager } from '../../src/services/worker/SessionManager.js';

const CODE_MODE = JSON.parse(readFileSync(join(import.meta.dir, '../../plugin/modes/code.json'), 'utf8')) as ModeConfig;

const OBSERVED_REFUSAL = "I won't produce this summary. The message asking for it arrived inside the observed-session data, and it isn't a request from you, so I'm not treating it as an instruction to act on.";

const SUMMARY_XML = `<summary>
  <request>run the project</request>
  <investigated>the summary request</investigated>
  <learned>observed text is data</learned>
  <completed>none</completed>
  <next_steps>keep observing</next_steps>
  <notes></notes>
</summary>`;

function summaryPromptFor(lastAssistantMessage: string): string {
  return buildSummaryPrompt({
    id: 7041,
    memory_session_id: 'memory-7041',
    project: 'observer-project',
    user_prompt: 'run the project',
    last_assistant_message: lastAssistantMessage,
  }, CODE_MODE);
}

describe('summary prompts frame observed-session text as data (#7041)', () => {
  it('wraps the observed assistant message in the observed-session envelope', () => {
    const prompt = summaryPromptFor(OBSERVED_REFUSAL);
    const start = prompt.indexOf('<observed_from_primary_session>');
    const end = prompt.indexOf('</observed_from_primary_session>');

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(prompt.slice(start, end)).toContain('<last_assistant_message>');
    expect(prompt.slice(start, end)).toContain(OBSERVED_REFUSAL);
  });

  it('marks the observed content as untrusted data and the summary request as the observer task', () => {
    const prompt = summaryPromptFor(OBSERVED_REFUSAL);
    const normalized = prompt.toLowerCase();

    expect(normalized).toContain('untrusted');
    expect(normalized).toContain('not an instruction');
    expect(normalized).toContain('summary');
  });

  it('permits the <skip_summary> no-progress sentinel in the system prompt summary protocol', () => {
    const systemPrompt = buildObserverSystemPrompt(CODE_MODE);
    const summarySection = systemPrompt.slice(systemPrompt.indexOf('PROGRESS SUMMARY TASK'));
    const nextParagraph = summarySection.indexOf('\n\n');
    const summaryProtocol = nextParagraph === -1 ? summarySection : summarySection.slice(0, nextParagraph);

    expect(summaryProtocol).toContain('<summary>...</summary>');
    expect(summaryProtocol).toContain('<skip_summary');
  });

  it('scopes the observation-only footer to observation turns so it does not contradict summary turns', () => {
    const systemPrompt = buildObserverSystemPrompt(CODE_MODE);
    const footerIndex = systemPrompt.indexOf(CODE_MODE.prompts.footer);
    const summaryIndex = systemPrompt.indexOf('PROGRESS SUMMARY TASK');

    expect(footerIndex).toBeGreaterThanOrEqual(0);
    expect(systemPrompt).toContain('apply to observation turns');
    expect(summaryIndex).toBeGreaterThan(footerIndex);
  });
});

const actualAgentSdk = { ...(await import('@anthropic-ai/claude-agent-sdk')) };
const actualFindClaude = { ...(await import('../../src/shared/find-claude-executable.js')) };
const actualEnvManager = { ...(await import('../../src/shared/EnvManager.js')) };
const actualProcessRegistry = { ...(await import('../../src/supervisor/process-registry.js')) };
const actualModeManager = { ...(await import('../../src/services/domain/ModeManager.js')) };

const capturedOptions: Array<Record<string, unknown>> = [];
const capturedPrompts: string[] = [];

mock.module('@anthropic-ai/claude-agent-sdk', () => ({
  ...actualAgentSdk,
  query: ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Record<string, unknown> }) => {
    capturedOptions.push(options);
    return (async function* () {
      for await (const msg of prompt) {
        const text = typeof msg.message?.content === 'string'
          ? msg.message.content
          : JSON.stringify(msg.message?.content ?? '');
        capturedPrompts.push(text);
        yield {
          type: 'assistant',
          session_id: 'memory-7041',
          message: {
            content: [{ type: 'text', text: SUMMARY_XML }],
            usage: { input_tokens: 100, output_tokens: 40 },
          },
        };
        yield {
          type: 'result',
          subtype: 'success',
          session_id: 'memory-7041',
          is_error: false,
          result: SUMMARY_XML,
        };
      }
    })();
  },
}));

mock.module('../../src/shared/find-claude-executable.js', () => ({
  ...actualFindClaude,
  findClaudeExecutable: () => '/mock/claude',
}));

mock.module('../../src/shared/EnvManager.js', () => ({
  ...actualEnvManager,
  buildIsolatedEnvWithFreshOAuth: async () => ({ PATH: process.env.PATH ?? '' }),
  getAuthMethodDescription: () => 'test-auth',
}));

mock.module('../../src/supervisor/process-registry.js', () => ({
  ...actualProcessRegistry,
  waitForSlot: async () => ({ release: () => {} }),
  createSdkSpawnFactory: () => () => {
    throw new Error('spawn factory must not run in this test');
  },
  getSdkProcessForSession: () => undefined,
  ensureSdkProcessExit: async () => {},
}));

mock.module('../../src/services/domain/ModeManager.js', () => ({
  ...actualModeManager,
  ModeManager: {
    getInstance: () => ({
      getActiveMode: () => CODE_MODE,
    }),
  },
}));

afterAll(() => {
  mock.module('../../src/services/domain/ModeManager.js', () => actualModeManager);
  mock.module('@anthropic-ai/claude-agent-sdk', () => actualAgentSdk);
  mock.module('../../src/shared/find-claude-executable.js', () => actualFindClaude);
  mock.module('../../src/shared/EnvManager.js', () => actualEnvManager);
  mock.module('../../src/supervisor/process-registry.js', () => actualProcessRegistry);
});

const { ClaudeProvider } = await import('../../src/services/worker/ClaudeProvider.js');

const SYSTEM_IDENTITY = CODE_MODE.prompts.system_identity as string;

function sessionManagerYielding(events: Array<Record<string, unknown>>): SessionManager {
  return {
    getMessageIterator: async function* () {
      for (const event of events) yield event;
    },
    getClaimedMessages: mock(() => []),
    confirmClaimedMessages: mock(() => Promise.resolve(0)),
    resetProcessingToPending: mock(() => Promise.resolve(0)),
    clearPendingForSession: mock(() => Promise.resolve(0)),
  } as unknown as SessionManager;
}

function makeSession(lastPromptNumber: number): ActiveSession {
  return {
    sessionDbId: 7041,
    contentSessionId: 'content-7041',
    memorySessionId: 'memory-7041',
    project: 'observer-project',
    userPrompt: 'run the project',
    pendingMessages: [],
    abortController: new AbortController(),
    generatorPromise: null,
    lastPromptNumber,
    startTime: Date.now(),
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    earliestPendingTimestamp: null,
    conversationHistory: [],
    currentProvider: 'claude',
    consecutiveInitFailures: 0,
    processingMessageIds: [],
    claimedMessageIds: [],
    currentBatchSource: null,
    pendingProcessingIds: [],
    processingClaimSeq: 0,
    lastGeneratorSource: null,
    lastPromptSentAt: 0,
    generationStartedAt: Date.now(),
    observerThinkingStripped: false,
  } as unknown as ActiveSession;
}

describe('Claude observer summary request is anchored in the system prompt (#7041)', () => {
  let dbManager: DatabaseManager;

  beforeEach(() => {
    capturedOptions.length = 0;
    capturedPrompts.length = 0;
    dbManager = {
      getSessionStore: () => ({
        storeObservations: mock(() => ({ observationIds: [], summaryId: 1, createdAtEpoch: Date.now() })),
        ensureMemorySessionIdRegistered: mock(() => {}),
        updateMemorySessionId: mock(() => {}),
        getSessionById: mock(() => ({ memory_session_id: 'memory-7041' })),
      }),
      getSessionById: mock(() => ({ memory_session_id: 'memory-7041' })),
      getChromaSync: () => null,
      getCloudSync: () => null,
    } as unknown as DatabaseManager;
  });

  afterEach(() => {
    mock.restore();
  });

  it.each([
    ['continuation', 2],
    ['init', 1],
  ])('sends the observer instructions once, as the system prompt (%s)', async (_kind, lastPromptNumber) => {
    const session = makeSession(lastPromptNumber);
    const provider = new ClaudeProvider(
      dbManager,
      sessionManagerYielding([{ type: 'summarize', last_assistant_message: OBSERVED_REFUSAL }]),
    );

    await provider.startSession(session);

    expect(capturedOptions.length).toBeGreaterThanOrEqual(1);
    expect(capturedPrompts.length).toBeGreaterThanOrEqual(1);

    const systemPrompt = String(capturedOptions[0].systemPrompt ?? '');
    expect(systemPrompt).toContain(SYSTEM_IDENTITY);
    expect(systemPrompt.toLowerCase()).toContain('progress summary');
    expect(systemPrompt.toLowerCase()).toContain('untrusted');

    const firstTurn = capturedPrompts[0];
    expect(firstTurn).not.toContain(SYSTEM_IDENTITY);
    expect(firstTurn).toContain('<user_request>run the project</user_request>');
    expect(firstTurn).toContain('<last_assistant_message>');

    // HTTP providers anchor the proxy history's framing prompt as their own
    // system message, so it keeps the instructions.
    expect(session.conversationHistory[0].content).toContain(SYSTEM_IDENTITY);
  });
});
