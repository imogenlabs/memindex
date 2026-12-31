import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { NormalizedHookInput } from '../../src/cli/types.js';
import type { WatchTarget } from '../../src/services/transcripts/types.js';
import { MUSE_AGENT_SCHEMA } from '../../src/services/integrations/MuseAgentInstaller.js';

const sessionInitCalls: NormalizedHookInput[] = [];
const observationCalls: Array<Record<string, unknown>> = [];
const summarizeCalls: Array<Record<string, unknown>> = [];

import * as realSessionInit from '../../src/cli/handlers/session-init.js';
import * as realShared from '../../src/services/worker/http/shared.js';

const realSessionInitSnapshot = { ...realSessionInit };
const realSharedSnapshot = { ...realShared };

const fakeSessionInit = async (input: NormalizedHookInput) => {
  sessionInitCalls.push(input);
  return { continue: true, suppressOutput: true };
};

mock.module('../../src/cli/handlers/session-init.js', () => ({
  sessionInitHandler: { execute: fakeSessionInit },
  recordSessionPrompt: fakeSessionInit,
}));

mock.module('../../src/services/worker/http/shared.js', () => ({
  ingestObservation: async (payload: Record<string, unknown>) => {
    observationCalls.push(payload);
    return { ok: true, sessionDbId: 1 };
  },
  ingestSummarize: async (payload: Record<string, unknown>) => {
    summarizeCalls.push(payload);
    return { ok: true };
  },
}));

afterAll(() => {
  mock.module('../../src/cli/handlers/session-init.js', () => realSessionInitSnapshot);
  mock.module('../../src/services/worker/http/shared.js', () => realSharedSnapshot);
});

import { logger } from '../../src/utils/logger.js';
import { formatIdleSegmentSessionId, TranscriptWatcher } from '../../src/services/transcripts/watcher.js';

const fixturePath = join(__dirname, '..', 'fixtures', 'muse-agent-session.jsonl');
const fixtureLines = readFileSync(fixturePath, 'utf-8').trim().split('\n');

const waitMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Muse agent TranscriptWatcher (AC1-AC4)', () => {
  let tmpRoot: string;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];
  const activeWatchers: TranscriptWatcher[] = [];

  beforeEach(() => {
    sessionInitCalls.length = 0;
    observationCalls.length = 0;
    summarizeCalls.length = 0;
    tmpRoot = join(tmpdir(), `memindex-muse-agent-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tmpRoot, { recursive: true });
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
    ];
  });

  afterEach(() => {
    for (const watcher of activeWatchers.splice(0)) {
      watcher.stop();
    }
    loggerSpies.forEach((spy) => spy.mockRestore());
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  function createMuseLog(lines: string[], agentId = '64e37798-xxxx'): string {
    const sessionsDir = join(tmpRoot, 'agents', `agent-${agentId}`, 'sessions');
    mkdirSync(sessionsDir, { recursive: true });
    const logPath = join(sessionsDir, `${agentId}.jsonl`);
    writeFileSync(logPath, lines.length > 0 ? lines.join('\n') + '\n' : '', 'utf-8');
    return logPath;
  }

  function makeWatch(overrides: Partial<WatchTarget> = {}): WatchTarget {
    return {
      name: 'muse-agent',
      schema: 'muse-agent',
      path: join(tmpRoot, 'agents', 'agent-*', 'sessions', '*.jsonl'),
      workspace: tmpRoot,
      project: 'muse-agent',
      startAtEnd: false,
      idleSplitMinutes: 30,
      ...overrides,
    };
  }

  it('AC1 & AC2: maps user, assistant, function_call, function_call_output and ignores session_header and developer messages', async () => {
    createMuseLog(fixtureLines);
    const statePath = join(tmpRoot, 'state.json');
    const watcher = new TranscriptWatcher(
      {
        version: 1,
        schemas: { 'muse-agent': MUSE_AGENT_SCHEMA },
        watches: [makeWatch({ startAtEnd: false, idleSplitMinutes: 30 })],
      },
      statePath,
      'in-process',
      undefined,
      0,
    );
    activeWatchers.push(watcher);
    await watcher.start();
    await waitMs(80);

    const expectedSessionId = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T05:27:47Z'));

    // AC2: only the real user message is recorded as a user prompt (no session_header, no developer role)
    expect(sessionInitCalls).toHaveLength(1);
    expect(sessionInitCalls[0]).toMatchObject({
      sessionId: expectedSessionId,
      prompt: 'I have completed the app setup.',
      platform: 'muse-agent',
      cwd: tmpRoot,
    });

    // AC1: function_call paired with function_call_output by call_id
    expect(observationCalls).toHaveLength(1);
    expect(observationCalls[0]).toMatchObject({
      contentSessionId: expectedSessionId,
      platformSource: 'muse-agent',
      toolName: 'onboarding.create_name_widget',
      toolUseId: 'xxx',
      toolInput: { keep_muse: true, user_name: 'Michael' },
      toolResponse: { ok: true, kind: 'option', widget_id: 'xxx', embed_token: '' },
      cwd: tmpRoot,
    });
  });

  it('AC3: splits sessions on a 30+ minute created_at gap and summarizes the previous segment', async () => {
    const secondSegmentUser = JSON.stringify({
      type: 'item',
      seq: 8,
      source: 'runtime',
      item: { type: 'message', role: 'user', text: 'Let us pick a name now.' },
      created_at: '2026-09-26T06:00:00Z', // 32m 10s after 05:27:50Z
    });
    createMuseLog([...fixtureLines, secondSegmentUser]);
    const statePath = join(tmpRoot, 'state.json');
    const watcher = new TranscriptWatcher(
      {
        version: 1,
        schemas: { 'muse-agent': MUSE_AGENT_SCHEMA },
        watches: [makeWatch({ startAtEnd: false, idleSplitMinutes: 30 })],
      },
      statePath,
      'in-process',
      undefined,
      0,
    );
    activeWatchers.push(watcher);
    await watcher.start();
    await waitMs(80);

    const firstSessionId = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T05:27:47Z'));
    const secondSessionId = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T06:00:00Z'));
    expect(firstSessionId).not.toBe(secondSessionId);

    // First segment was ended with its lastAssistantMessage before starting segment 2
    expect(summarizeCalls).toHaveLength(1);
    expect(summarizeCalls[0]).toMatchObject({
      contentSessionId: firstSessionId,
      platformSource: 'muse-agent',
      lastAssistantMessage: 'Hey Michael, ...\n<message_break/>\nWhat would you like to call me?',
    });

    // Both user prompts recorded under their respective segment session IDs
    expect(sessionInitCalls).toHaveLength(2);
    expect(sessionInitCalls[0].sessionId).toBe(firstSessionId);
    expect(sessionInitCalls[1].sessionId).toBe(secondSessionId);
    expect(sessionInitCalls[1].prompt).toBe('Let us pick a name now.');
  });

  it('AC3: ends the current session after idle timeout without waiting for the next line', async () => {
    const tightLines = [
      fixtureLines[0],
      fixtureLines[1],
      JSON.stringify({
        type: 'item',
        seq: 1,
        source: 'runtime.onboarding',
        item: { type: 'message', role: 'user', text: 'I have completed the app setup.' },
        created_at: '2026-09-26T05:27:47.000Z',
      }),
      JSON.stringify({
        type: 'item',
        seq: 7,
        source: 'runtime',
        item: { type: 'message', role: 'assistant', text: 'Hey Michael, ...\n<message_break/>\nWhat would you like to call me?' },
        created_at: '2026-09-26T05:27:47.050Z',
      }),
    ];
    const logPath = createMuseLog(tightLines);
    const statePath = join(tmpRoot, 'state.json');
    // 0.002 minutes = 120ms idle timeout (tightLines are 50ms apart, so they stay in one segment)
    const watcher = new TranscriptWatcher(
      {
        version: 1,
        schemas: { 'muse-agent': MUSE_AGENT_SCHEMA },
        watches: [makeWatch({ startAtEnd: false, idleSplitMinutes: 0.002 })],
      },
      statePath,
      'in-process',
      undefined,
      0,
    );
    activeWatchers.push(watcher);
    await watcher.start();

    // Wait for idle timeout to fire with NO new line appended
    await waitMs(250);

    const firstSessionId = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T05:27:47.000Z'));
    expect(summarizeCalls).toHaveLength(1);
    expect(summarizeCalls[0]).toMatchObject({
      contentSessionId: firstSessionId,
      platformSource: 'muse-agent',
      lastAssistantMessage: 'Hey Michael, ...\n<message_break/>\nWhat would you like to call me?',
    });

    // Appending a new line afterwards starts a brand-new segment
    const nextUser = JSON.stringify({
      type: 'item',
      seq: 9,
      source: 'runtime',
      item: { type: 'message', role: 'user', text: 'Back after a break.' },
      created_at: '2026-09-26T05:28:05Z',
    });
    appendFileSync(logPath, nextUser + '\n', 'utf-8');
    await waitMs(100);

    const secondSessionId = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T05:28:05Z'));
    expect(sessionInitCalls).toHaveLength(2);
    expect(sessionInitCalls[1].sessionId).toBe(secondSessionId);
  });

  it('AC3: schedules a retry when ending an idle segment fails, instead of dropping its summary', async () => {
    const logPath = createMuseLog([fixtureLines[0], fixtureLines[1], JSON.stringify({
      type: 'item', seq: 1, source: 'runtime',
      item: { type: 'message', role: 'user', text: 'Hello.' },
      created_at: '2026-09-26T05:27:47.000Z',
    })]);
    void logPath;
    const watcher = new TranscriptWatcher(
      { version: 1, schemas: { 'muse-agent': MUSE_AGENT_SCHEMA }, watches: [makeWatch({ idleSplitMinutes: 0.002 })] },
      join(tmpRoot, 'state.json'),
      'in-process',
      undefined,
      0,
    );
    activeWatchers.push(watcher);
    const internals = watcher as unknown as {
      processor: { endSession: (...args: unknown[]) => Promise<void> };
      idleSplitTimers: Map<string, unknown>;
      idleSplitEndAttempts: Map<string, number>;
    };
    let failures = 0;
    internals.processor.endSession = async () => {
      failures += 1;
      throw new Error('summary not accepted');
    };
    await watcher.start();
    await waitMs(250);

    expect(failures).toBe(1);
    expect([...internals.idleSplitEndAttempts.values()]).toEqual([1]);
    expect(internals.idleSplitTimers.size).toBe(1);
  });

  it('AC3: a new line cancels the pending idle deadline before it is processed', async () => {
    const logPath = createMuseLog([fixtureLines[0], fixtureLines[1], JSON.stringify({
      type: 'item', seq: 1, source: 'runtime',
      item: { type: 'message', role: 'user', text: 'First.' },
      created_at: '2026-09-26T05:27:47.000Z',
    })]);
    const watcher = new TranscriptWatcher(
      { version: 1, schemas: { 'muse-agent': MUSE_AGENT_SCHEMA }, watches: [makeWatch({ idleSplitMinutes: 0.003 })] },
      join(tmpRoot, 'state.json'),
      'in-process',
      undefined,
      0,
    );
    activeWatchers.push(watcher);
    await watcher.start();
    // Keep the segment alive with lines closer together than the 180 ms idle gap.
    for (let i = 0; i < 4; i++) {
      await waitMs(80);
      appendFileSync(logPath, JSON.stringify({
        type: 'item', seq: 10 + i, source: 'runtime',
        item: { type: 'message', role: 'assistant', text: `Reply ${i}` },
        created_at: '2026-09-26T05:27:47.000Z',
      }) + '\n', 'utf-8');
    }
    await waitMs(60);
    expect(summarizeCalls).toHaveLength(0);
    await waitMs(300);
    expect(summarizeCalls).toHaveLength(1);
  });

  it('AC3: keeps the same segment session ID across watcher restarts within the idle window', async () => {
    const logPath = createMuseLog(fixtureLines);
    const statePath = join(tmpRoot, 'state.json');

    const watcher1 = new TranscriptWatcher(
      {
        version: 1,
        schemas: { 'muse-agent': MUSE_AGENT_SCHEMA },
        watches: [makeWatch({ startAtEnd: false, idleSplitMinutes: 30 })],
      },
      statePath,
      'in-process',
      undefined,
      0,
    );
    activeWatchers.push(watcher1);
    await watcher1.start();
    await waitMs(80);
    watcher1.stop();

    const expectedSessionId = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T05:27:47Z'));
    expect(sessionInitCalls).toHaveLength(1);
    expect(sessionInitCalls[0].sessionId).toBe(expectedSessionId);

    // Restart watcher with the same persisted state and append a line 5 minutes later (< 30m)
    const watcher2 = new TranscriptWatcher(
      {
        version: 1,
        schemas: { 'muse-agent': MUSE_AGENT_SCHEMA },
        watches: [makeWatch({ startAtEnd: true, idleSplitMinutes: 30 })],
      },
      statePath,
      'in-process',
      undefined,
      50,
    );
    activeWatchers.push(watcher2);
    await watcher2.start();
    await waitMs(40);

    const followUp = JSON.stringify({
      type: 'item',
      seq: 8,
      source: 'runtime',
      item: { type: 'message', role: 'user', text: 'Call yourself Nova.' },
      created_at: '2026-09-26T05:32:50Z', // 5m after 05:27:50Z
    });
    appendFileSync(logPath, followUp + '\n', 'utf-8');
    await waitMs(150);

    expect(summarizeCalls).toHaveLength(0);
    expect(sessionInitCalls).toHaveLength(2);
    expect(sessionInitCalls[1].sessionId).toBe(expectedSessionId);
    expect(sessionInitCalls[1].prompt).toBe('Call yourself Nova.');
  });

  const userLine = (text: string, at: string, extra: Record<string, unknown> = {}) => JSON.stringify({
    type: 'item', source: 'runtime', item: { type: 'message', role: 'user', text }, created_at: at, ...extra,
  });

  it('replays pending lines of the previous segment into their own session after a restart', async () => {
    const logPath = createMuseLog([fixtureLines[0], userLine('First ask.', '2026-09-26T05:27:47Z')]);
    const otherLog = createMuseLog([], 'other-xxxx');
    const statePath = join(tmpRoot, 'state.json');
    const config = { version: 1 as const, schemas: { 'muse-agent': MUSE_AGENT_SCHEMA }, watches: [makeWatch()] };
    // Work of the first file's second line on stays pending: accepted, not yet written.
    let sequence = 0;
    let pendingFrom = Infinity;
    const gate = {
      sequence: () => sequence,
      drainedThrough: (sessions: ReadonlyMap<string, string>, upTo: number) =>
        ![...sessions.keys()].some(id => id.startsWith('64e37798')) || upTo < pendingFrom,
    };
    const before = new TranscriptWatcher(config, statePath, 'in-process', gate, 20);
    activeWatchers.push(before);
    await before.start();
    await waitMs(60);
    sequence = pendingFrom = 1;
    appendFileSync(logPath, userLine('Second ask, still pending.', '2026-09-26T05:30:00Z') + '\n');
    await waitMs(80);
    sequence = 2;
    appendFileSync(logPath, userLine('After the gap.', '2026-09-26T06:30:00Z') + '\n');
    await waitMs(80);
    // Another file saves the shared state while the first one's lines are pending.
    appendFileSync(otherLog, userLine('Elsewhere.', '2026-09-26T06:30:00Z') + '\n');
    await waitMs(80);
    before.stop();

    const first = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T05:27:47Z'));
    const second = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T06:30:00Z'));
    sessionInitCalls.length = 0;
    const after = new TranscriptWatcher(config, statePath, 'in-process', undefined, 20);
    activeWatchers.push(after);
    await after.start();
    await waitMs(100);
    expect(sessionInitCalls.map(call => [call.sessionId, call.prompt])).toEqual([
      [first, 'Second ask, still pending.'],
      [second, 'After the gap.'],
    ]);
  });

  it('reads waiting lines before a restored segment can time out', async () => {
    const logPath = createMuseLog([fixtureLines[0], userLine('First ask.', '2026-09-26T05:27:47Z')]);
    const statePath = join(tmpRoot, 'state.json');
    const config = { version: 1 as const, schemas: { 'muse-agent': MUSE_AGENT_SCHEMA }, watches: [makeWatch()] };
    const before = new TranscriptWatcher(config, statePath, 'in-process', undefined, 20);
    activeWatchers.push(before);
    await before.start();
    await waitMs(80);
    before.stop();
    // The last save is older than the idle gap, and a line of the same segment came after it.
    const state = JSON.parse(readFileSync(statePath, 'utf-8'));
    state.segments[logPath].lastReceivedMs = Date.now() - 35 * 60_000;
    writeFileSync(statePath, JSON.stringify(state));
    appendFileSync(logPath, userLine('Second ask.', '2026-09-26T05:32:47Z') + '\n');
    sessionInitCalls.length = summarizeCalls.length = 0;
    const after = new TranscriptWatcher(config, statePath, 'in-process', undefined, 20);
    activeWatchers.push(after);
    // A slow first read, so a deadline set too early would pass before it.
    const prime = spyOn(after as any, 'primeFromFirstLine').mockImplementation(() => waitMs(60));
    try {
      await after.start();
      await waitMs(160);
    } finally { prime.mockRestore(); }
    const first = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T05:27:47Z'));
    expect(sessionInitCalls.map(call => [call.sessionId, call.prompt])).toEqual([[first, 'Second ask.']]);
    expect(summarizeCalls).toEqual([]);
  });

  it('still times out a restored segment with nothing left to read', async () => {
    const logPath = createMuseLog([fixtureLines[0], userLine('First ask.', '2026-09-26T05:27:47Z')]);
    const statePath = join(tmpRoot, 'state.json');
    const config = { version: 1 as const, schemas: { 'muse-agent': MUSE_AGENT_SCHEMA }, watches: [makeWatch()] };
    const before = new TranscriptWatcher(config, statePath, 'in-process', undefined, 20);
    activeWatchers.push(before);
    await before.start();
    await waitMs(80);
    before.stop();
    const state = JSON.parse(readFileSync(statePath, 'utf-8'));
    state.segments[logPath].lastReceivedMs = Date.now() - 35 * 60_000;
    writeFileSync(statePath, JSON.stringify(state));
    summarizeCalls.length = 0;
    const after = new TranscriptWatcher(config, statePath, 'in-process', undefined, 20);
    activeWatchers.push(after);
    await after.start();
    await waitMs(100);
    expect(summarizeCalls).toHaveLength(1);
  });

  it('uses the segment id even when each line names a session', async () => {
    const at = '2026-09-26T05:27:47Z';
    const later = '2026-09-26T06:30:00Z';
    for (const [name, schema] of [
      ['path', { ...MUSE_AGENT_SCHEMA, sessionIdPath: 'sid' }],
      ['field', { ...MUSE_AGENT_SCHEMA, events: MUSE_AGENT_SCHEMA.events.map(event => ({ ...event, fields: { ...event.fields, sessionId: 'sid' } })) }],
    ] as const) {
      sessionInitCalls.length = summarizeCalls.length = 0;
      createMuseLog([userLine('One.', at, { sid: 'line-id' }), userLine('Two.', later, { sid: 'line-id' })], `ids-${name}`);
      const watcher = new TranscriptWatcher(
        { version: 1, schemas: { 'muse-agent': schema }, watches: [makeWatch({ path: join(tmpRoot, 'agents', `agent-ids-${name}`, 'sessions', '*.jsonl') })] },
        join(tmpRoot, `state-${name}.json`), 'in-process', undefined, 0,
      );
      activeWatchers.push(watcher);
      await watcher.start();
      await waitMs(80);
      const ids = sessionInitCalls.map(call => call.sessionId);
      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
      expect(ids).not.toContain('line-id');
      expect(summarizeCalls.map(call => call.contentSessionId)).toEqual([ids[0]]);
    }
  });

  it('AC4: startAtEnd skips existing history and only records newly appended lines with the header session_id', async () => {
    const logPath = createMuseLog(fixtureLines);
    const statePath = join(tmpRoot, 'state.json');

    const watcher = new TranscriptWatcher(
      {
        version: 1,
        schemas: { 'muse-agent': MUSE_AGENT_SCHEMA },
        watches: [makeWatch({ startAtEnd: true, idleSplitMinutes: 30 })],
      },
      statePath,
      'in-process',
      undefined,
      50,
    );
    activeWatchers.push(watcher);
    await watcher.start();
    await waitMs(80);

    // Existing history was not replayed
    expect(sessionInitCalls).toHaveLength(0);
    expect(observationCalls).toHaveLength(0);

    // Append new line after startup
    const livePrompt = JSON.stringify({
      type: 'item',
      seq: 10,
      source: 'runtime',
      item: { type: 'message', role: 'user', text: 'Fresh live prompt.' },
      created_at: '2026-09-26T09:15:00Z',
    });
    appendFileSync(logPath, livePrompt + '\n', 'utf-8');
    await waitMs(150);

    const expectedSessionId = formatIdleSegmentSessionId('64e37798-xxxx', Date.parse('2026-09-26T09:15:00Z'));
    expect(sessionInitCalls).toHaveLength(1);
    expect(sessionInitCalls[0]).toMatchObject({
      sessionId: expectedSessionId,
      prompt: 'Fresh live prompt.',
      platform: 'muse-agent',
    });
  });
});
