import { spyOn } from 'bun:test';
import * as fs from 'fs';
import { join } from 'path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../../src/services/worker/SessionManager.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { HookSpool, hookSpoolKeyFor, HOOK_SPOOL_RETRY_WINDOW_MS } from '../../../src/shared/hook-spool.js';
import { ingestSummarize } from '../../../src/services/worker/http/shared.js';

const root = process.env.PRIVACY_FIXTURE_ROOT!;
const input = process.env.PRIVACY_FIXTURE_INPUT!;
SettingsDefaultsManager.loadFromFile = () => ({ ...SettingsDefaultsManager.getAllDefaults(), MEMINDEX_LOG_LEVEL: 'ERROR' });
const snapshots: Array<{ text: string; mode: number; directoryMode: number }> = [];
const rename = fs.renameSync;
spyOn(fs, 'renameSync').mockImplementation((from, to) => {
  if (String(from).endsWith('.tmp')) snapshots.push({
    text: fs.readFileSync(from, 'utf8'), mode: fs.statSync(from).mode & 0o777,
    directoryMode: fs.statSync(join(String(from), '..')).mode & 0o777,
  });
  rename(from, to);
});
fs.mkdirSync(join(root, 'jobs'), { mode: 0o755 });
const store = new SessionStore(join(root, 'jobs', 'worker.db'));
const db = { getSessionStore: () => store, getSessionById: (id: number) => store.getSessionById(id) };
const manager = new SessionManager(db as any);
const sid = store.createSDKSession('privacy-session', 'project', 'Public task', undefined, 'claude');
store.saveUserPrompt('privacy-session', 1, 'Public task', sid);
const deps = { dbManager: db, sessionManager: manager, eventBroadcaster: { broadcastSummarizeQueued() {} } } as any;
await ingestSummarize({ contentSessionId: 'privacy-session', platformSource: 'claude', lastAssistantMessage: input, summaryJobKey: 'direct' }, deps);
// The internal entry point must also enforce the same disk boundary.
manager.queueSummarize(sid, input, 1, 1234, 'internal');
manager.getSummaryJobStore()!.sent(['internal'], 'paid-attempt');
const spool = new HookSpool(join(root, 'spool'));
for (const turnId of ['handoff', 'pending', 'expired']) spool.enqueue('summarize', {
  contentSessionId: 'privacy-session', platformSource: 'claude', lastAssistantMessage: input, turnId,
}, turnId === 'expired' ? Date.now() - HOOK_SPOOL_RETRY_WINDOW_MS - 1000 : undefined);
let acknowledged = false;
const drain = await spool.drain(async (entry, markHandedOff) => {
  if (entry.kind !== 'summarize' || entry.payload.turnId !== 'handoff') return false;
  const key = `summarize-${hookSpoolKeyFor('summarize', entry.payload)}`;
  await ingestSummarize({ ...entry.payload, summaryJobKey: key }, deps, { markHandedOff() {
    if (!manager.getSummaryJobStore()!.get(key)) throw new Error('Acknowledged before durable write');
    acknowledged = true;
    markHandedOff();
  } });
  return true;
});
// Write then rename (with the real rename, so it is not recorded as a snapshot): the test reads
// ready.json as soon as it exists and must never see it half-written.
fs.writeFileSync(join(root, 'ready.json.part'), JSON.stringify({ snapshots, drain, acknowledged, sid }), { mode: 0o600 });
rename(join(root, 'ready.json.part'), join(root, 'ready.json'));
setInterval(() => {}, 1000);
