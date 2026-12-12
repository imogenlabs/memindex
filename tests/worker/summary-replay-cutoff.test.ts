import { expect, test, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { ingestSummarize } from '../../src/services/worker/http/shared.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';

for (const reversed of [false, true]) test(`summary replay keeps the accepted import timestamp cutoff (reversed=${reversed})`, async () => {
  const settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => SettingsDefaultsManager.getAllDefaults());
  const store = new SessionStore(':memory:');
  const db = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as any;
  let manager = new SessionManager(db);
  const sid = store.createSDKSession('imported', 'fixture', 'task', undefined, 'claude');
  try {
    const prompts: Array<[number, string]> = [[100, ''], [200, 'Public imported prompt']];
    for (const [time, prompt] of reversed ? prompts.toReversed() : prompts) store.saveUserPrompt('imported', 2, prompt, sid, undefined, undefined, time);
    const deps = () => ({ dbManager: db, sessionManager: manager, eventBroadcaster: { broadcastSummarizeQueued() {} } as any });
    expect(await ingestSummarize({ contentSessionId: 'imported', platformSource: 'claude', enqueuedAtEpochMs: 150, lastAssistantMessage: 'private turn' }, deps())).toEqual({ status: 'skipped', reason: 'private' });
    expect(await ingestSummarize({ contentSessionId: 'imported', platformSource: 'claude', enqueuedAtEpochMs: 250, lastAssistantMessage: 'Public reply' }, deps())).toEqual({ status: 'accepted' });
    manager.getMessageBuffer().dispose(sid);
    manager = new SessionManager(db);
    expect(manager.replaySummaryJobs()).toEqual([sid]);
    expect(manager.getMessageBuffer().getMessagesByIds(sid)).toEqual([expect.objectContaining({ last_assistant_message: 'Public reply', prompt_number: 2 })]);
  } finally { manager.removeSessionImmediate(sid); store.close(); settings.mockRestore(); }
});
