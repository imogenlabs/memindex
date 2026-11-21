import { afterEach, expect, it, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionManager } from '../../src/services/worker/SessionManager.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { HookSpool } from '../../src/shared/hook-spool.js';
import { removeTree } from '../../src/shared/safe-remove.js';

const hidden = 'summary-private-canary';
const credential = `sk-${'SummaryFixture123'.repeat(3)}`;
const input = `Visible <private>${hidden}</private> ${credential}`;
const cleaned = "Visible  <redacted type='openai_key'/>";
let root: string;
let child: ReturnType<typeof Bun.spawn> | undefined;
let store: SessionStore | undefined;
let settings: ReturnType<typeof spyOn> | undefined;
afterEach(async () => {
  if (child) { child.kill('SIGKILL'); await child.exited; child = undefined; }
  store?.close(); store = undefined;
  settings?.mockRestore(); settings = undefined;
  if (root) removeTree(root, tmpdir());
});

function assertClean(text: string): void {
  expect(text).not.toContain(hidden);
  expect(text).not.toContain(credential);
}
function assertTree(directory: string, checkPermissions = true): void {
  if (checkPermissions && process.platform !== 'win32') expect(statSync(directory).mode & 0o777).toBe(0o700);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) { assertTree(path, checkPermissions); continue; }
    assertClean(readFileSync(path).toString());
    if (checkPermissions && process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  }
}
async function crashAfterHandoff() {
  root = mkdtempSync(join(tmpdir(), 'summary-job-privacy-'));
  child = Bun.spawn([process.execPath, 'tests/fixtures/worker/summary-job-privacy.ts'], {
    env: { ...process.env, MEMINDEX_DATA_DIR: join(root, 'data'), MEMINDEX_REDACT_ENABLED: 'true',
      MEMINDEX_REDACT_DISABLED_BUILTINS: '', PRIVACY_FIXTURE_ROOT: root, PRIVACY_FIXTURE_INPUT: input },
    stdout: 'ignore', stderr: 'pipe', timeout: 15000,
  });
  const ready = join(root, 'ready.json');
  const deadline = Date.now() + 10000;
  while (!existsSync(ready) && child.exitCode === null && Date.now() < deadline) await Bun.sleep(10);
  if (!existsSync(ready)) throw new Error(`Fixture did not hand off: ${await new Response(child.stderr).text()}`);
  const state = JSON.parse(readFileSync(ready, 'utf8'));
  expect(state.acknowledged).toBe(true);
  expect(state.drain).toEqual({ drained: 1, retained: 1, expired: 1, quarantined: 0 });
  child.kill('SIGKILL');
  await child.exited;
  expect(child.signalCode).toBe('SIGKILL');
  child = undefined;
  return state;
}
function reopen(): SessionManager {
  settings = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => SettingsDefaultsManager.getAllDefaults());
  store = new SessionStore(join(root, 'jobs', 'worker.db'));
  return new SessionManager({ getSessionStore: () => store!, getSessionById: (id: number) => store!.getSessionById(id) } as any);
}

it('sanitizes every summary disk write and atomic temporary before handoff, including SQLite and WAL', async () => {
  const { snapshots, sid } = await crashAfterHandoff();
  expect(snapshots.some((item: any) => item.text.includes('lastAssistantMessage'))).toBe(true);
  for (const snapshot of snapshots) {
    assertClean(snapshot.text);
    if (process.platform !== 'win32') {
      expect(snapshot.mode).toBe(0o600);
      expect(snapshot.directoryMode).toBe(0o700);
    }
  }
  // Scan raw bytes before SQLite can recover/checkpoint or remove its sidecars.
  assertTree(root, false);
  assertTree(join(root, 'jobs'));
  assertTree(join(root, 'spool'));
  const manager = reopen();
  expect(manager.replaySummaryJobs()).toEqual([sid]);
  const messages = manager.getMessageBuffer().getMessagesByIds(sid);
  expect(messages).toHaveLength(3);
  for (const message of messages) expect(message.last_assistant_message).toBe(cleaned);
  expect(manager.getMessageBuffer().getParkedMessages(sid)).toEqual([
    { messageId: expect.any(Number), clientAttemptId: 'paid-attempt' },
  ]);
});

it('cleans legacy pending and expired captures without deleting or changing unfinished summary jobs', async () => {
  const { sid } = await crashAfterHandoff();
  const manager = reopen();
  const before = manager.getSummaryJobStore()!.unfinished();
  expect(before).toHaveLength(3);
  const spoolDir = join(root, 'spool');
  unlinkSync(join(spoolDir, '.privacy-v1'));
  mkdirSync(join(spoolDir, 'pending'), { recursive: true, mode: 0o755 });
  for (const directory of ['pending', 'expired']) {
    writeFileSync(join(spoolDir, directory, 'legacy.json'), JSON.stringify({ input, enqueuedAtEpochMs: 123 }), { mode: 0o644 });
    writeFileSync(join(spoolDir, directory, 'interrupted.tmp'), input, { mode: 0o644 });
  }
  new HookSpool(spoolDir);
  assertTree(spoolDir);
  for (const directory of ['pending', 'expired']) {
    expect(JSON.parse(readFileSync(join(spoolDir, directory, 'legacy.json'), 'utf8'))).toEqual({ input: cleaned, enqueuedAtEpochMs: 123 });
    expect(existsSync(join(spoolDir, directory, 'interrupted.tmp'))).toBe(false);
  }
  // Reopen again: an open SQLite connection could conceal an unlinked file.
  expect(existsSync(join(root, 'jobs', 'worker.db'))).toBe(true);
  store!.close(); store = undefined;
  settings!.mockRestore(); settings = undefined;
  const recovered = reopen();
  expect(recovered.getSummaryJobStore()!.unfinished()).toEqual(before);
  expect(recovered.replaySummaryJobs()).toEqual([sid]);
  expect(recovered.getTotalQueueDepth()).toBe(2);
  for (const message of recovered.getMessageBuffer().getMessagesByIds(sid)) expect(message.last_assistant_message).toBe(cleaned);
});
