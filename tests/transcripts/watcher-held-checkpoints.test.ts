import { afterAll, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
