import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { normalizeStoredPromptText } from '../../src/services/sqlite/prompt-storage.js';
import { logger } from '../../src/utils/logger.js';

const PRIVATE_PROMPT = '<private>my prod DB password is Hunter2!, connect with it and run the migration</private>';

let spies: ReturnType<typeof spyOn>[] = [];

beforeEach(() => {
  spies = (['debug', 'info', 'warn'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
});

describe('a wholly private first prompt never reaches the note writer', () => {
  it('is stored as empty text, never as the raw prompt', () => {
    expect(normalizeStoredPromptText(PRIVATE_PROMPT)).toBe('');

    const store = new SessionStore(':memory:');
    try {
      const id = store.createSDKSession('private-first', 'project', PRIVATE_PROMPT);
      expect(store.getSessionById(id)?.user_prompt).toBe('');
    } finally {
      store.close();
    }
  });

  it('is stripped again when an older row still holds the raw prompt', () => {
    const dbManager = {
      getSessionById: () => ({
        content_session_id: 'private-first',
        memory_session_id: null,
        project: 'project',
        platform_source: 'claude',
        user_prompt: PRIVATE_PROMPT,
      }),
      getSessionStore: () => ({
        getPromptNumberFromUserPrompts: () => 0,
        getLatestPromptTextFromUserPrompts: () => null,
      }),
    } as unknown as DatabaseManager;

    const session = new SessionManager(dbManager).initializeSession(1);

    expect(session.userPrompt).not.toContain('Hunter2');
    expect(JSON.stringify(spies.map(spy => spy.mock.calls))).not.toContain('Hunter2');
  });

  it('strips a private prompt that arrives with the request or from the latest saved prompt', () => {
    const dbManager = {
      getSessionById: () => ({
        content_session_id: 'private-first',
        memory_session_id: null,
        project: 'project',
        platform_source: 'claude',
        user_prompt: '',
      }),
      getSessionStore: () => ({
        getPromptNumberFromUserPrompts: () => 1,
        getLatestPromptTextFromUserPrompts: () => `deploy it ${PRIVATE_PROMPT}`,
      }),
    } as unknown as DatabaseManager;

    const fromRequest = new SessionManager(dbManager).initializeSession(1, `ship it ${PRIVATE_PROMPT}`);
    expect(fromRequest.userPrompt).toBe('ship it');

    const fromLatest = new SessionManager(dbManager).initializeSession(2);
    expect(fromLatest.userPrompt).toBe('deploy it');
    expect(JSON.stringify(spies.map(spy => spy.mock.calls))).not.toContain('Hunter2');
  });
});
