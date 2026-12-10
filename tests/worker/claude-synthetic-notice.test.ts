import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import type { ActiveSession } from '../../src/services/worker-types.js';

const actualSdk = { ...(await import('@anthropic-ai/claude-agent-sdk')) };
const actualFindClaude = { ...(await import('../../src/shared/find-claude-executable.js')) };
const actualEnv = { ...(await import('../../src/shared/EnvManager.js')) };

const NOTICE = 'API Error: Repeated 529 Overloaded errors. Try again later.';

let withNotice = true;
let modelText = '';
const sdkQuery = mock((_input: unknown) => (async function* () {
  if (withNotice) {
    yield { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: NOTICE }], stop_reason: null } };
  }
  if (modelText) {
    yield { type: 'assistant', message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: modelText }], stop_reason: null } };
  }
  yield { type: 'result', subtype: 'success', is_error: false, result: modelText, stop_reason: 'end_turn' };
})());

mock.module('@anthropic-ai/claude-agent-sdk', () => ({ ...actualSdk, query: sdkQuery }));
mock.module('../../src/shared/find-claude-executable.js', () => ({
  ...actualFindClaude, findClaudeExecutable: () => '/mock/claude',
}));
mock.module('../../src/shared/EnvManager.js', () => ({
  ...actualEnv,
  buildIsolatedEnvWithFreshOAuth: async () => ({ PATH: '/mock/bin' }),
}));

const { ClaudeProvider } = await import('../../src/services/worker/ClaudeProvider.js');

let settings: Record<string, string> = SettingsDefaultsManager.getAllDefaults();

function makeSession(): ActiveSession {
  return {
    sessionDbId: 7,
    contentSessionId: 'synthetic-notice-session',
    project: 'test-project',
    abortController: new AbortController(),
  } as ActiveSession;
}

type Compressor = {
  compressField(
    text: string, budgetChars: number, session: ActiveSession, modelId: string, claudePath: string, signal: AbortSignal,
  ): Promise<{ text: string; truncated: boolean } | null>;
};

function compress(): Promise<{ text: string; truncated: boolean } | null> {
  const provider = new ClaudeProvider({} as never, {} as never) as unknown as Compressor;
  return provider.compressField('x'.repeat(20_000), 6_400, makeSession(), 'haiku', '/mock/claude', new AbortController().signal);
}

beforeEach(() => {
  sdkQuery.mockClear();
  withNotice = true;
  modelText = '';
  settings = { ...SettingsDefaultsManager.getAllDefaults() };
  spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => settings);
});

afterEach(() => mock.restore());
afterAll(() => {
  mock.module('@anthropic-ai/claude-agent-sdk', () => actualSdk);
  mock.module('../../src/shared/find-claude-executable.js', () => actualFindClaude);
  mock.module('../../src/shared/EnvManager.js', () => actualEnv);
});

describe("Claude standalone prompt ignores the CLI's <synthetic> notices", () => {
  it('keeps a CLI notice out of the condensed field text', async () => {
    modelText = 'condensed reply';
    await expect(compress()).resolves.toEqual({ text: 'condensed reply', truncated: false });
  });

  it('returns null when only a CLI notice is emitted', async () => {
    await expect(compress()).resolves.toBeNull();
  });

  it('still returns model text when no notice comes', async () => {
    withNotice = false;
    modelText = 'clean condensed reply';
    await expect(compress()).resolves.toEqual({ text: 'clean condensed reply', truncated: false });
  });
});
