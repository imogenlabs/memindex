import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ingestSummarize } from '../../src/services/worker/http/shared.js';
import { paidSendBudgetForClaimedBatch } from '../../src/services/worker/paid-send-budget.js';
import { withRetry } from '../../src/services/worker/retry.js';
import { ClassifiedProviderError } from '../../src/services/worker/provider-errors.js';
import type { DatabaseManager } from '../../src/services/worker/DatabaseManager.js';

let store: SessionStore;
let manager: SessionManager;
let db: DatabaseManager;
let sid: number;
let settings: ReturnType<typeof SettingsDefaultsManager.getAllDefaults>;
let settingsSpy: ReturnType<typeof spyOn>;
const key = `summarize-${'a'.repeat(64)}`;
const summary = { request: 'Finished task', investigated: '', learned: '', completed: 'Stored once', next_steps: '', notes: null };

beforeEach(() => {
  settings = SettingsDefaultsManager.getAllDefaults();
  settingsSpy = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => settings);
  store = new SessionStore(':memory:');
  db = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) } as DatabaseManager;
  manager = new SessionManager(db);
  sid = store.createSDKSession('session', 'project', 'Do the task', undefined, 'claude');
  store.saveUserPrompt('session', 1, 'Do the task', sid);
});

afterEach(() => {
  manager.removeSessionImmediate(sid);
  store.close();
  settingsSpy.mockRestore();
});

it('persists the original job before acknowledgement and deduplicates replay before acknowledgement', async () => {
  const payload = { contentSessionId: 'session', platformSource: 'claude', lastAssistantMessage: 'Finished', summaryJobKey: key };
  await ingestSummarize(payload, { dbManager: db, sessionManager: manager,
    eventBroadcaster: { broadcastSummarizeQueued() {} } as any,
  }, { markHandedOff() {
    const jobs = manager.getSummaryJobStore()!;
    expect(jobs.get(key)?.state).toBe('pending');
    expect(JSON.parse(jobs.get(key)!.message).last_assistant_message).toBe('Finished');
  } });
  manager.getMessageBuffer().dispose(sid);
  manager = new SessionManager(db);
  expect(manager.replaySummaryJobs()).toEqual([sid]);
  await ingestSummarize({ ...payload, lastAssistantMessage: 'Changed retry payload' }, {
    dbManager: db, sessionManager: manager, eventBroadcaster: { broadcastSummarizeQueued() {} } as any,
  });
  expect(manager.getMessageBuffer().getMessagesByIds(sid)).toEqual([
    expect.objectContaining({ summaryJobKey: key, last_assistant_message: 'Finished', prompt_number: 1 }),
  ]);
});

it('does not acknowledge a summary when its durable write fails', async () => {
  manager.getSummaryJobStore();
  store.db.run("CREATE TRIGGER reject_summary BEFORE INSERT ON summary_jobs BEGIN SELECT RAISE(FAIL, 'disk write failed'); END");
  let acknowledged = false;
  await expect(ingestSummarize({ contentSessionId: 'session', platformSource: 'claude', summaryJobKey: key }, {
    dbManager: db, sessionManager: manager, eventBroadcaster: { broadcastSummarizeQueued() {} } as any,
  }, { markHandedOff() { acknowledged = true; } })).rejects.toThrow('disk write failed');
  expect(acknowledged).toBe(false);
  expect(manager.getTotalQueueDepth()).toBe(0);
});

it('deduplicates direct summary retries while preserving distinct prompt identities', () => {
  manager.queueSummarize(sid, 'Finished', 1);
  manager.queueSummarize(sid, 'Finished', 1);
  expect(manager.getTotalQueueDepth()).toBe(1);
  manager.getMessageBuffer().dispose(sid);
  manager = new SessionManager(db);
  manager.replaySummaryJobs();
  manager.queueSummarize(sid, 'Finished', 1);
  expect(manager.getTotalQueueDepth()).toBe(1);
  manager.queueSummarize(sid, 'Finished', 2);
  expect(manager.getTotalQueueDepth()).toBe(2);
});

it('commits storage and completion together and returns the same stored result on replay', () => {
  manager.queueSummarize(sid, 'Finished', 1, 1234, key);
  store.ensureMemorySessionIdRegistered(sid, 'memory');
  const jobs = manager.getSummaryJobStore()!;
  expect(() => jobs.storeResult([key], () => {
    store.storeSummary('memory', 'project', summary, 1);
    throw new Error('interrupted storage');
  }, false)).toThrow('interrupted storage');
  expect(store.db.query('SELECT * FROM session_summaries').all()).toEqual([]);
  expect(jobs.get(key)?.state).toBe('pending');
  expect(store.isHookSpoolEntryConsumed(`confirmed:${key}`)).toBe(false);
  const write = () => store.storeObservations('memory', 'project', [], summary, 1);
  const first = jobs.storeResult([key], write, false);
  expect(jobs.storeResult([key], write, false)).toEqual(first);
  expect(store.db.query('SELECT request FROM session_summaries').all()).toEqual([{ request: 'Finished task' }]);
  expect(store.isHookSpoolEntryConsumed(`confirmed:${key}`)).toBe(true);
});

it('retains the paid-send identity across restart until an operator explicitly resends', () => {
  const id = manager.queueSummarize(sid, 'Finished', 1, undefined, key);
  const session = manager.getSession(sid)!;
  session.claimedMessageIds = [id];
  const budget = paidSendBudgetForClaimedBatch(session)!;
  budget.reservePaidSend();
  manager.getMessageBuffer().dispose(sid);
  manager = new SessionManager(db);
  expect(manager.replaySummaryJobs()).toEqual([]);
  expect(manager.getTotalQueueDepth()).toBe(0);
  expect(manager.getMessageBuffer().getParkedMessages(sid)).toEqual([
    { messageId: expect.any(Number), clientAttemptId: budget.clientAttemptId },
  ]);
  expect(manager.resendParkedBatch(sid)).toHaveLength(1);
  expect(manager.getTotalQueueDepth()).toBe(1);
  expect(manager.getSummaryJobStore()!.get(key)?.state).toBe('pending');
});

for (const outcome of ['rejected', 'refused_before_work'] as const) {
  for (const earlierPaidSend of [false, true]) {
    it(`replays safely after ${outcome}, with earlier paid send ${earlierPaidSend}`, async () => {
      const id = manager.queueSummarize(sid, 'Finished', 1, undefined, key);
      manager.getSession(sid)!.claimedMessageIds = [id];
      const budget = paidSendBudgetForClaimedBatch(manager.getSession(sid)!)!;
      if (earlierPaidSend) budget.recordPaidSend();
      await expect(withRetry(async () => {
        throw new ClassifiedProviderError('Provider refused the request', {
          kind: 'auth_invalid', paidSendOutcome: outcome, cause: null,
        });
      }, { maxRetries: 0, paidSendBudget: budget })).rejects.toThrow('Provider refused');
      manager.getMessageBuffer().dispose(sid);
      manager = new SessionManager(db);
      expect(manager.replaySummaryJobs()).toEqual(earlierPaidSend ? [] : [sid]);
      expect(manager.getTotalQueueDepth()).toBe(earlierPaidSend ? 0 : 1);
      expect(manager.getMessageBuffer().getParkedMessages(sid)).toHaveLength(earlierPaidSend ? 1 : 0);
    });
  }
}

for (const policy of ['observer disabled', 'summaries disabled', 'excluded checkout', 'private prompt']) {
  it(`does not replay accepted work after ${policy}`, () => {
    manager.queueSummarize(sid, 'Finished', 1, undefined, key);
    manager.getMessageBuffer().dispose(sid);
    if (policy === 'observer disabled') settings.MEMINDEX_OBSERVER_ENABLED = 'false';
    if (policy === 'summaries disabled') settings.MEMINDEX_DISABLE_SUMMARY = 'true';
    if (policy === 'excluded checkout') {
      store.setSessionCwd(sid, '/excluded/project');
      settings.MEMINDEX_EXCLUDED_PROJECTS = '/excluded/project';
    }
    if (policy === 'private prompt') store.db.query("UPDATE user_prompts SET prompt_text = '' WHERE session_db_id = ?").run(sid);
    manager = new SessionManager(db);
    expect(manager.replaySummaryJobs()).toEqual([]);
    expect(manager.getTotalQueueDepth()).toBe(0);
    expect(manager.getSummaryJobStore()!.unfinished()).toEqual([]);
    expect(store.isHookSpoolEntryConsumed(`confirmed:${key}`)).toBe(false);
  });
}

for (const tagged of [false, true]) {
  it(`redacts summary ingestion once before durable storage (tagged: ${tagged})`, async () => {
    settings.MEMINDEX_REDACT_ENABLED = 'true';
    settings.MEMINDEX_REDACT_CUSTOM_PATTERNS = JSON.stringify([{ name: 'token', regex: 'token' }]);
    _resetRedactionConfigCache();
    try {
      await ingestSummarize({ contentSessionId: 'session', platformSource: 'claude',
        lastAssistantMessage: tagged ? 'Public <private>hidden</private> token' : 'Public token', summaryJobKey: key }, {
        dbManager: db, sessionManager: manager, eventBroadcaster: { broadcastSummarizeQueued() {} } as any,
      });
      const message = JSON.parse(manager.getSummaryJobStore()!.get(key)!.message);
      expect(message.last_assistant_message).toBe(tagged ? "Public  <redacted type='token'/>" : "Public <redacted type='token'/>");
    } finally { _resetRedactionConfigCache(); }
  });
}
