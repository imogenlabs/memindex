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
