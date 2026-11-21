import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import { GeminiProvider } from '../../../src/services/worker/GeminiProvider.js';
import { ModeManager } from '../../../src/services/domain/ModeManager.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { HookSpool } from '../../../src/shared/hook-spool.js';
import { drainHookSpool } from '../../../src/services/worker/hook-spool-drain.js';
import { setIngestContext } from '../../../src/services/worker/http/shared.js';
import type { DatabaseManager } from '../../../src/services/worker/DatabaseManager.js';

const phase = process.argv[2];
const directory = process.env.MEMINDEX_DATA_DIR!;
ModeManager.getInstance().loadMode('code');
SettingsDefaultsManager.loadFromFile = () => ({
  ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_GEMINI_API_KEY: 'fixture-key',
  MEMINDEX_GEMINI_RATE_LIMITING_ENABLED: 'false', MEMINDEX_FOLDER_CLAUDEMD_ENABLED: 'false',
});
const store = new SessionStore(join(directory, 'memory.db'));
const db = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id),
  getChromaSync: () => null, getCloudSync: () => null } as unknown as DatabaseManager;
const manager = new SessionManager(db);
const spool = new HookSpool(join(directory, 'spool'));
setIngestContext({ dbManager: db, sessionManager: manager,
  eventBroadcaster: { broadcastSummarizeQueued() {} } as any, ensureGeneratorRunning: async () => {} });
const payload = { contentSessionId: 'crash-session', platformSource: 'claude',
  turnId: 'turn-1', lastAssistantMessage: 'Finished the task' };
let sid = store.findSessionDbIdByContentSessionId('crash-session', 'claude');
if (sid === null) {
  sid = store.createSDKSession('crash-session', 'fixture-project', 'Finish the task', undefined, 'claude');
  store.saveUserPrompt('crash-session', 1, 'Finish the task', sid);
  spool.enqueue('summarize', payload);
}
await drainHookSpool(spool);
if (phase === 'handoff') {
  console.log('HANDED_OFF');
  await new Promise(() => {});
}
if (phase === 'stored') {
  manager.confirmClaimedMessages = async () => {
    console.log('STORED');
    await new Promise(() => {});
    return 0;
  };
}
const realFetch = globalThis.fetch;
globalThis.fetch = ((_input, init) => realFetch(process.env.FIXTURE_PROVIDER_URL!, init)) as typeof fetch;
const session = manager.getSession(sid);
if (session && manager.getTotalQueueDepth() > 0) {
  await new GeminiProvider(db, manager).startSession(session, { broadcastProcessingStatus() {
    if (manager.getTotalQueueDepth() === 0) session.abortController.abort();
  } });
}
// A repeated Stop after restart must not create another job or send.
spool.enqueue('summarize', payload);
await drainHookSpool(spool);
console.log(JSON.stringify({ rows: store.db.query('SELECT request, prompt_number FROM session_summaries').all(),
  pending: manager.getTotalQueueDepth(), parked: manager.getMessageBuffer().getParkedMessages(sid).length }));
manager.removeSessionImmediate(sid);
store.close();
