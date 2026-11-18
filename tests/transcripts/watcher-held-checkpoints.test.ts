import { afterAll, expect, it, mock, spyOn } from 'bun:test';
import { appendFileSync, mkdtempSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionMessageBuffer } from '../../src/services/worker/SessionMessageBuffer.js';
import { setIngestContext } from '../../src/services/worker/http/shared.js';
import type { TranscriptCheckpointGate } from '../../src/services/transcripts/types.js';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import { loadWatchState, saveWatchState } from '../../src/services/transcripts/state.js';
import { removeTree } from '../../src/shared/safe-remove.js';
import * as ingest from '../../src/services/worker/http/shared.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';

const root = mkdtempSync(join(tmpdir(), 'memindex-held-checkpoints-'));
afterAll(() => removeTree(root, tmpdir()));

async function readAll(watcher: TranscriptWatcher, file: string, watch: object, schema: object): Promise<void> {
  await (watcher as any).addTailer(file, watch, schema);
  await (watcher as any).tailers.get(file).readTask;
}

for (const restart of [false, true]) it(`commits a cross-file tool consumption only with its stored result${restart ? ' after replay' : ''}`, async () => {
  const a = join(root, `cross-owner-${restart}.jsonl`);
  const b = join(root, `cross-result-${restart}.jsonl`);
  const c = join(root, `cross-other-${restart}.jsonl`);
  const state = join(root, `cross-state-${restart}.json`);
  const record = (value: unknown) => JSON.stringify(value) + '\n';
  const use = record({ type: 'use', session: 'held-session', id: 'tool-1', name: 'Read', input: { path: 'A' } });
  const result = record({ type: 'result', session: 'held-session', id: 'tool-1', output: 'B result' });
  writeFileSync(a, use);
  writeFileSync(b, result);
  writeFileSync(c, record({ type: 'assistant', session: 'other-session', text: 'finished' }));
  const schema: TranscriptSchema = { name: 'cross', sessionIdPath: 'session', events: [
    { name: 'use', match: { path: 'type', equals: 'use' }, action: 'tool_use', fields: { toolId: 'id', toolName: 'name', toolInput: 'input' } },
    { name: 'result', match: { path: 'type', equals: 'result' }, action: 'tool_result', fields: { toolId: 'id', toolResponse: 'output' } },
    { name: 'assistant', match: { path: 'type', equals: 'assistant' }, action: 'assistant_message', fields: { message: 'text' } },
  ] };
  const watch = { name: 'cross', path: a, workspace: '/repo', project: 'fixture-project', schema };
  saveWatchState(state, { offsets: { [a]: Buffer.byteLength(use), [b]: 0 }, cwds: { [a]: '/repo' },
    pendingTools: { [a]: { 'cross:held-session': { 'tool-1': { toolName: 'Read', toolInput: { path: 'A' } } } } } });
  let sequence = 0;
  let stored = 0;
  const queued: ingest.ObservationPayload[] = [];
  const observation = spyOn(ingest, 'ingestObservation').mockImplementation(async (payload, handoff) => {
    queued.push(payload);
    sequence++;
    handoff?.markHandedOff?.();
    return { ok: true, sessionDbId: 1 };
  });
  const gate = { sequence: () => sequence,
    drainedThrough: (sessions: ReadonlyMap<string, string>, through: number) => !sessions.has('held-session') || through <= stored };
  const first = new TranscriptWatcher({ version: 1, watches: [] }, state, 'in-process', gate);
  let resumed: TranscriptWatcher | undefined;
  try {
    await readAll(first, a, watch, schema);
    await readAll(first, b, { ...watch, path: b }, schema);
    expect(queued).toHaveLength(1);
    if (restart) {
      appendFileSync(a, record({ type: 'use', session: 'held-session', id: 'later', name: 'Write', input: { path: 'later' } }));
      await (first as any).tailers.get(a).readNewData();
    }
    await readAll(first, c, { ...watch, path: c }, schema);
    const held = loadWatchState(state);
    expect(held.offsets[b]).toBe(0);
    expect(held.pendingTools?.[a]?.['cross:held-session']?.['tool-1']).toMatchObject({ toolName: 'Read' });
    expect(held.pendingTools?.[a]?.['cross:held-session']?.later).toBeUndefined();
    let current = first;
    if (restart) {
      first.stop();
      queued.length = 0;
      resumed = new TranscriptWatcher({ version: 1, watches: [] }, state, 'in-process', gate);
      current = resumed;
      await readAll(current, a, watch, schema);
      await readAll(current, b, { ...watch, path: b }, schema);
      expect(queued).toHaveLength(1);
    }
    expect(queued[0]).toMatchObject({ toolName: 'Read', toolInput: { path: 'A' }, toolResponse: 'B result' });
    stored = sequence;
    (current as any).commitHeldCheckpoints();
    const done = loadWatchState(state);
    expect(done.offsets[b]).toBe(Buffer.byteLength(result));
    expect(done.pendingTools?.[a]?.['cross:held-session']?.['tool-1']).toBeUndefined();
    if (restart) expect(done.pendingTools?.[a]?.['cross:held-session']?.later).toMatchObject({ toolName: 'Write' });
  } finally {
    first.stop();
    resumed?.stop();
    observation.mockRestore();
  }
});

it('keeps coalesced result consumption selective when an older owner checkpoint drains later', async () => {
  const a = join(root, 'delayed-owner.jsonl');
  const b = join(root, 'coalesced-result.jsonl');
  const c = join(root, 'independent-checkpoint.jsonl');
  const state = join(root, 'delayed-owner-state.json');
  const record = (value: unknown) => JSON.stringify(value) + '\n';
  const use = record({ type: 'use', session: 'held-session', id: 'tool-1', name: 'Read', input: { path: 'A' } });
  writeFileSync(a, use
    + record({ type: 'observe', session: 'blocked-session', name: 'Write', input: { path: 'blocked' }, output: 'blocked' })
    + record({ type: 'use', session: 'blocked-session', id: 'later', name: 'Write', input: { path: 'later' } }));
  writeFileSync(b, record({ type: 'result', session: 'held-session', id: 'tool-1', output: 'B result' })
    + record({ type: 'assistant', session: 'held-session', text: 'finished' }));
  writeFileSync(c, record({ type: 'assistant', session: 'other-session', text: 'finished' }));
  const schema: TranscriptSchema = { name: 'selective', sessionIdPath: 'session', events: [
    { name: 'use', match: { path: 'type', equals: 'use' }, action: 'tool_use', fields: { toolId: 'id', toolName: 'name', toolInput: 'input' } },
    { name: 'result', match: { path: 'type', equals: 'result' }, action: 'tool_result', fields: { toolId: 'id', toolResponse: 'output' } },
    { name: 'observe', match: { path: 'type', equals: 'observe' }, action: 'observation', fields: { toolName: 'name', toolInput: 'input', toolResponse: 'output' } },
    { name: 'assistant', match: { path: 'type', equals: 'assistant' }, action: 'assistant_message', fields: { message: 'text' } },
  ] };
  const watch = { name: 'selective', path: a, workspace: '/repo', project: 'fixture-project', schema };
  saveWatchState(state, { offsets: { [a]: Buffer.byteLength(use), [b]: 0 }, cwds: { [a]: '/repo' },
    pendingTools: { [a]: { 'selective:held-session': { 'tool-1': { toolName: 'Read', toolInput: { path: 'A' } } } } } });
  let sequence = 0;
  const pending = new Map<string, number>();
  const queued: ingest.ObservationPayload[] = [];
  const observation = spyOn(ingest, 'ingestObservation').mockImplementation(async (payload, handoff) => {
    queued.push(payload);
    pending.set(payload.contentSessionId, ++sequence);
    handoff?.markHandedOff?.();
    return { ok: true, sessionDbId: sequence };
  });
  const gate = { sequence: () => sequence,
    drainedThrough: (sessions: ReadonlyMap<string, string>, through: number) =>
      ![...sessions.keys()].some(session => (pending.get(session) ?? Infinity) <= through) };
  const watcher = new TranscriptWatcher({ version: 1, watches: [] }, state, 'in-process', gate);
  try {
    await readAll(watcher, a, watch, schema);
    await readAll(watcher, b, { ...watch, path: b }, schema);
    await readAll(watcher, c, { ...watch, path: c }, schema);
    expect(queued).toHaveLength(2);
    expect(queued[1]).toMatchObject({ toolName: 'Read', toolInput: { path: 'A' }, toolResponse: 'B result' });
    expect(loadWatchState(state).pendingTools?.[a]?.['selective:held-session']?.['tool-1']).toBeDefined();
    pending.delete('held-session');
    (watcher as any).commitHeldCheckpoints();
    const storedResult = loadWatchState(state);
    expect(storedResult.offsets[b]).toBe(statSync(b).size);
    expect(storedResult.offsets[a]).toBe(Buffer.byteLength(use));
    expect(storedResult.pendingTools?.[a]?.['selective:held-session']?.['tool-1']).toBeUndefined();
    expect(storedResult.pendingTools?.[a]?.['selective:blocked-session']?.later).toBeUndefined();
    pending.delete('blocked-session');
    (watcher as any).commitHeldCheckpoints();
    const storedOwner = loadWatchState(state);
    expect(storedOwner.offsets[a]).toBe(statSync(a).size);
    expect(storedOwner.pendingTools?.[a]?.['selective:held-session']?.['tool-1']).toBeUndefined();
    expect(storedOwner.pendingTools?.[a]?.['selective:blocked-session']?.later).toMatchObject({ toolName: 'Write' });
  } finally {
    watcher.stop();
    observation.mockRestore();
  }
});

it('retains saved tool inputs while a resumed result waits for storage and another file checkpoints', async () => {
  const file = join(root, 'resumed-tool.jsonl');
  const otherFile = join(root, 'other-session.jsonl');
  const state = join(root, 'resumed-tool-state.json');
  const toolInput = { command: 'pwd' };
  const use = JSON.stringify({ type: 'use', session: 'held-session', id: 'tool-1', name: 'Bash', input: toolInput }) + '\n';
  const result = JSON.stringify({ type: 'result', session: 'held-session', id: 'tool-1', output: 'fixture-output' }) + '\n';
  writeFileSync(file, use + result);
  writeFileSync(otherFile, JSON.stringify({ type: 'assistant', session: 'other-session', text: 'finished' }) + '\n');
  const schema: TranscriptSchema = { name: 'saved-tools', sessionIdPath: 'session', events: [
    { name: 'use', match: { path: 'type', equals: 'use' }, action: 'tool_use',
      fields: { toolId: 'id', toolName: 'name', toolInput: 'input' } },
    { name: 'result', match: { path: 'type', equals: 'result' }, action: 'tool_result',
      fields: { toolId: 'id', toolResponse: 'output' } },
    { name: 'assistant', match: { path: 'type', equals: 'assistant' }, action: 'assistant_message', fields: { message: 'text' } },
  ] };
  const watch = { name: 'saved-tools', path: file, workspace: '/repo', project: 'fixture-project', schema };
  saveWatchState(state, {
    offsets: { [file]: Buffer.byteLength(use) },
    cwds: { [file]: '/repo' },
    pendingTools: { [file]: { 'saved-tools:held-session': { 'tool-1': { toolName: 'Bash', toolInput } } } },
  });
  let sequence = 0;
  const queued: ingest.ObservationPayload[] = [];
  const observation = spyOn(ingest, 'ingestObservation').mockImplementation(async (payload, handoff) => {
    queued.push(payload);
    sequence++;
    handoff?.markHandedOff?.();
    return { ok: true, sessionDbId: 1 };
  });
  const gate = { sequence: () => sequence,
    drainedThrough: (sessions: ReadonlyMap<string, string>, through: number) => !sessions.has('held-session') || through === 0 };
  const first = new TranscriptWatcher({ version: 1, watches: [] }, state, 'in-process', gate);
  let resumed: TranscriptWatcher | undefined;
  try {
    await readAll(first, file, watch, schema);
    expect(queued).toHaveLength(1);
    await readAll(first, otherFile, { ...watch, path: otherFile }, schema);
    expect(loadWatchState(state).offsets[file]).toBe(Buffer.byteLength(use));
    first.stop();
    queued.length = 0;
    resumed = new TranscriptWatcher({ version: 1, watches: [] }, state);
    await readAll(resumed, file, watch, schema);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ toolName: 'Bash', toolInput, toolResponse: 'fixture-output' });
    expect(loadWatchState(state).offsets[file]).toBe(Buffer.byteLength(use + result));
  } finally {
    first.stop();
    resumed?.stop();
    observation.mockRestore();
  }
});

it('replays accepted but unstored transcript work after a worker restart', async () => {
  const file = join(root, 'replay.jsonl');
  const state = join(root, 'replay-state.json');
  const lines = ['{"n":1}', '{"n":2}', '{"n":3}'];
  writeFileSync(file, lines.join('\n') + '\n');
  const schema = { name: 'replay', events: [] };
  const watch = { name: 'replay', path: file, schema };
  let sequence = 0;
  let stored = 0;
  const gate = { sequence: () => sequence, drainedThrough: (_sessions: unknown, through: number) => through <= stored };
  const first = new (TranscriptWatcher as any)({ version: 1, watches: [watch] }, state, 'in-process', gate);
  first.handleLine = async () => { sequence++; };
  try {
    await readAll(first, file, watch, schema);
    expect(loadWatchState(state).offsets[file] ?? 0).toBe(0);
    stored = 1;
    first.commitHeldCheckpoints();
    expect(loadWatchState(state).offsets[file]).toBe(Buffer.byteLength(lines[0] + '\n'));
  } finally { first.stop(); }
  const resumed = new TranscriptWatcher({ version: 1, watches: [watch] }, state);
  const replayed: string[] = [];
  (resumed as any).handleLine = async (line: string) => { replayed.push(line); };
  try {
    await readAll(resumed, file, watch, schema);
    expect(replayed).toEqual(lines.slice(1));
  } finally { resumed.stop(); }
});

it('saves the final offset after buffered transcript work is stored', async () => {
  const file = join(root, 'stored.jsonl');
  const state = join(root, 'stored-state.json');
  writeFileSync(file, '{"n":1}\n{"n":2}\n');
  const schema = { name: 'stored', events: [] };
  const watch = { name: 'stored', path: file, schema };
  let sequence = 0;
  let stored = 0;
  const gate = { sequence: () => sequence, drainedThrough: (_sessions: unknown, through: number) => through <= stored };
  const watcher = new (TranscriptWatcher as any)({ version: 1, watches: [watch] }, state, 'in-process', gate);
  watcher.handleLine = async () => { sequence++; };
  try {
    await readAll(watcher, file, watch, schema);
    expect(loadWatchState(state).offsets[file] ?? 0).toBe(0);
    stored = sequence;
    watcher.commitHeldCheckpoints();
    expect(loadWatchState(state).offsets[file]).toBe(statSync(file).size);
  } finally { watcher.stop(); }
});

it('does not restore a retired transcript\'s saved tool inputs when held work drains', async () => {
  const file = join(root, 'retired.jsonl');
  const state = join(root, 'retired-state.json');
  writeFileSync(file, '{"n":1}\n');
  const schema = { name: 'retired', events: [] };
  const watch = { name: 'retired', path: file, schema };
  let stored = false;
  const gate = { sequence: () => 1, drainedThrough: () => stored };
  const watcher = new (TranscriptWatcher as any)({ version: 1, watches: [watch] }, state, 'in-process', gate);
  watcher.handleLine = async (_line: string, _watch: unknown, _schema: unknown, _file: string, _id: unknown, context: any) => {
    context.pendingTools = { session: { tool: { toolName: 'Bash', toolInput: { token: 'fixture-secret' } } } };
  };
  try {
    await readAll(watcher, file, watch, schema);
    watcher.tailers.get(file).close();
    watcher.tailers.delete(file);
    unlinkSync(file);
    watcher.retirementCandidates.add(file);
    watcher.retireMissingTranscripts();
    stored = true;
    watcher.commitHeldCheckpoints();
    expect(loadWatchState(state).pendingTools?.[file]).toBeUndefined();
  } finally { watcher.stop(); }
});

// Live-only observer contract (AGENTS.md, docs/architecture/observer-lifecycle.md):
// a worker restart must not cause later, unrequested inference spend. The
// watcher holds its checkpoint while work is buffered, so after a restart it
// re-reads lines whose observation may already have committed.
it('a restart that re-reads a held checkpoint does not re-queue or re-spend on committed work, and fresh capture still starts', async () => {
  const dir = mkdtempSync(join(root, 'restart-no-spend-'));
  const path = join(dir, 'session.jsonl');
  const statePath = join(dir, 'state.json');
  const schema: TranscriptSchema = { name: 'restart', sessionIdPath: 'session', events: [
    { name: 'use', match: { path: 'type', equals: 'use' }, action: 'tool_use', fields: { toolId: 'id', toolName: 'name', toolInput: 'input' } },
    { name: 'result', match: { path: 'type', equals: 'result' }, action: 'tool_result', fields: { toolId: 'id', toolResponse: 'output' } },
  ] };
  const line = (record: unknown) => JSON.stringify(record) + '\n';
  writeFileSync(path,
    line({ session: 's', type: 'use', id: 'toolu_done', name: 'Read', input: { path: 'a' } })
    + line({ session: 's', type: 'result', id: 'toolu_done', output: 'contents' }));
  const watch = { name: 'restart', path, workspace: '/repo', schema };

  // The real ingestObservation, feeding a real SessionMessageBuffer. Starting
  // the generator is the only way queued work reaches the paid provider.
  const store = new SessionStore(new Database(':memory:'));
  let buffer = new SessionMessageBuffer();
  const queueObservation = mock((sessionDbId: number, message: { toolUseId?: string }) =>
    buffer.enqueue(sessionDbId, { type: 'observation', toolUseId: message.toolUseId } as any));
  const providerStarts = mock(async () => {});
  setIngestContext({
    sessionManager: { queueObservation } as any,
    dbManager: { getSessionStore: () => store } as any,
    eventBroadcaster: { broadcastObservationQueued: () => {} } as any,
    ensureGeneratorRunning: providerStarts,
  });
  // The checkpoint stays held: nothing the watcher buffered counts as stored.
  const heldGate: TranscriptCheckpointGate = { sequence: () => 0, drainedThrough: () => false };

  const first = new TranscriptWatcher({ version: 1, watches: [watch] }, statePath, 'in-process', heldGate);
  let second: TranscriptWatcher | undefined;
  try {
    await readAll(first, path, watch, schema);
    expect(queueObservation).toHaveBeenCalledTimes(1);
    expect(providerStarts).toHaveBeenCalledTimes(1);

    // The observer answered and its result committed with the terminal marker.
    const session = store.db.prepare(
      "SELECT platform_source FROM sdk_sessions WHERE content_session_id = 's'"
    ).get() as { platform_source: string };
    store.db.transaction(() => store.markCommittedToolUses({
      platformSource: session.platform_source, contentSessionId: 's', toolUseIds: ['toolu_done'],
    }))();

    // The worker dies before the held checkpoint is written.
    first.stop();
    expect(loadWatchState(statePath).offsets[path] ?? 0).toBe(0);

    // A fresh worker: the in-memory toolUseId dedup is gone, the DB is not.
    buffer = new SessionMessageBuffer();
    second = new TranscriptWatcher({ version: 1, watches: [watch] }, statePath, 'in-process', heldGate);
    await readAll(second, path, watch, schema);
    expect(queueObservation).toHaveBeenCalledTimes(1);
    expect(providerStarts).toHaveBeenCalledTimes(1);

    // New activity after the restart is still captured. The append can also
    // wake the tailer's own file watch, so count by tool use: the committed
    // one is never queued again, and the new one is queued and starts work.
    appendFileSync(path,
      line({ session: 's', type: 'use', id: 'toolu_new', name: 'Read', input: { path: 'b' } })
      + line({ session: 's', type: 'result', id: 'toolu_new', output: 'fresh' }));
    await (second as any).tailers.get(path).readNewData();
    const queuedFor = (toolUseId: string) => queueObservation.mock.calls
      .filter(call => (call[1] as { toolUseId?: string }).toolUseId === toolUseId).length;
    expect(queuedFor('toolu_done')).toBe(1);
    expect(queuedFor('toolu_new')).toBeGreaterThanOrEqual(1);
    expect(providerStarts.mock.calls.length).toBeGreaterThan(1);
  } finally {
    first.stop();
    second?.stop();
    store.close();
  }
});
