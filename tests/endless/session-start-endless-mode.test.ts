import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import express from 'express';
import { once } from 'events';
import type { Server } from 'http';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';

import * as realHookSettings from '../../src/shared/hook-settings.js';
import * as realOauthToken from '../../src/shared/oauth-token.js';
import * as realProjectName from '../../src/utils/project-name.js';
import * as realWorkerUtils from '../../src/shared/worker-utils.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { BottleRoutes } from '../../src/services/worker/http/routes/BottleRoutes.js';
import { bottlePathFor, bottlesDir } from '../../src/shared/bottle-files.js';
import { RENDER_BOTTLE_PATH } from '../../src/cli/handlers/endless-mode.js';
import {
  assistantText,
  makeTempDir,
  midTurnCompactedSession,
  userPrompt,
  writeTranscript,
} from './transcript-fixture.js';

const realHookSettingsSnapshot = { ...realHookSettings };
const realOauthTokenSnapshot = { ...realOauthToken };
const realProjectNameSnapshot = { ...realProjectName };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

type WorkerMode = 'forward' | 'down' | 'render-fails';
let workerMode: WorkerMode = 'forward';
let endlessSetting = 'true';
let memoryInstructionsSetting = 'false';
let baseUrl = '';
let forwardSpoolRequests = false;
const calls: Array<{ url: string; body: unknown }> = [];
const FALLBACK = { continue: true, reason: 'worker_unreachable', __testFallback: true };
const TIMELINE = 'context from worker';

mock.module('../../src/shared/hook-settings.js', () => ({
  ...realHookSettingsSnapshot,
  loadFromFileOnce: () => ({
    ...realHookSettingsSnapshot.loadFromFileOnce(),
    MEMINDEX_ENDLESS_MODE_ENABLED: endlessSetting,
    MEMINDEX_MEMORY_INSTRUCTIONS_ENABLED: memoryInstructionsSetting,
    MEMINDEX_CONTEXT_SHOW_TERMINAL_OUTPUT: 'false',
    MEMINDEX_CONTEXT_SHOW_LAST_MESSAGE: 'false',
    MEMINDEX_SESSION_START_INCLUDE_ALL_SOURCES: 'false',
    MEMINDEX_PROVIDER: 'codex',
    MEMINDEX_EXCLUDED_PROJECTS: '',
  }),
}));

mock.module('../../src/shared/oauth-token.js', () => ({ ...realOauthTokenSnapshot, readStaleMarker: () => null }));

mock.module('../../src/utils/project-name.js', () => ({
  ...realProjectNameSnapshot,
  getProjectContext: () => ({ primary: 'app', parent: null, isWorktree: false, allProjects: ['app'] }),
}));

mock.module('../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  executeWithWorkerFallback: async (url: string, method: string, body?: unknown) => {
    calls.push({ url, body });
    if (workerMode === 'down') return FALLBACK;
    if (url !== RENDER_BOTTLE_PATH) return TIMELINE;
    if (workerMode === 'render-fails') return { ...FALLBACK, reason: 'worker_api_500' };
    const response = await fetch(`${baseUrl}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return response.json();
  },
  isWorkerFallback: (result: unknown) =>
    typeof result === 'object' && result !== null && (result as { __testFallback?: unknown }).__testFallback === true,
  getWorkerPort: () => 38777,
  getViewerBaseUrl: () => 'http://127.0.0.1:38777',
  getViewerSshTunnelHint: () => '',
  consumeWorkerOutageNotice: async () => null,
  workerHttpRequest: async (url: string, options: { method?: string; body?: string } = {}) => {
    if (!forwardSpoolRequests) throw new Error('no worker in this test');
    return fetch(`${baseUrl}${url}`, {
      method: options.method, headers: { 'Content-Type': 'application/json' }, body: options.body,
    });
  },
}));

afterAll(() => {
  mock.module('../../src/shared/hook-settings.js', () => realHookSettingsSnapshot);
  mock.module('../../src/shared/oauth-token.js', () => realOauthTokenSnapshot);
  mock.module('../../src/utils/project-name.js', () => realProjectNameSnapshot);
  mock.module('../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
});

let store: SessionStore;
let server: Server;
let app: express.Express;
let transcriptPath: string;
let sid: string;

beforeEach(async () => {
  calls.length = 0;
  sid = randomUUID();
  workerMode = 'forward';
  endlessSetting = 'true';
  memoryInstructionsSetting = 'false';
  forwardSpoolRequests = false;
  store = new SessionStore(join(makeTempDir('e2e-db'), 'memindex.db'));
  const claudeConfigDir = makeTempDir('e2e-claude');
  transcriptPath = join(claudeConfigDir, 'projects', '-work-app', `${sid}.jsonl`);
  app = express();
  app.use(express.json());
  new BottleRoutes({ getSessionStore: () => store } as any, { claudeConfigDir }).setupRoutes(app);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  store.close();
});

async function sessionStart(sessionSource: 'startup' | 'resume' | 'clear' | 'compact', sessionId = sid) {
  const { contextHandler } = await import('../../src/cli/handlers/context.js');
  return contextHandler.execute({ sessionId, cwd: '/work/app', platform: 'claude-code', sessionSource, transcriptPath });
}

const renderCalls = () => calls.filter(call => call.url === RENDER_BOTTLE_PATH);

describe('Endless Mode end to end: compact → render → pointer', () => {
  it('fits a long inline record and memory instructions within the final delivery cap', async () => {
    const { MEMORY_PLUGIN_INSTRUCTIONS } = await import('../../src/shared/memory-instructions.js');
    memoryInstructionsSetting = 'true';
    writeTranscript(transcriptPath, [
      userPrompt('Continue the importer'),
      assistantText('😀 word '.repeat(1_500) + ' The final recorded state.'),
    ]);
    const result = await sessionStart('compact');
    const context = result.hookSpecificOutput?.additionalContext ?? '';

    expect(context.length).toBeLessThanOrEqual(10_000);
    expect(context).toStartWith('# [memindex] Endless Mode — session continuation');
    expect(context).toContain('<session-record-end>');
    expect(context.split('</session-record-end>')).toHaveLength(2);
    expect(context).toContain('The final recorded state.');
    expect(context).toContain('\n[…]\n');
    expect(context).toEndWith(`</session-record-end>\n\n${MEMORY_PLUGIN_INSTRUCTIONS}`);
    expect(context).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  });

  it('writes the bottle and points Claude at it after a compaction', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    const result = await sessionStart('compact');
    const context = result.hookSpecificOutput?.additionalContext ?? '';
    const bottlePath = bottlePathFor(sid);

    expect(context).toStartWith('# [memindex] Endless Mode — session continuation');
    expect(context).toContain(`    ${bottlePath}  (`);
    expect(context).toContain('Do not repeat it or redo work it describes as done');
    expect(context).toContain('Current task: Good. Now move the tokenizer into tokenizer.ts');
    expect(context).not.toContain(TIMELINE);
    expect(result.exitCode ?? 0).toBe(0);
    expect(context).toContain('<session-record-end>');
    expect(context).toContain('Moving the tokenizer now — creating tokenizer.ts with the scan loop.');
    expect(context).not.toContain('Before doing anything else, Read this file');

    const bottle = readFileSync(bottlePath, 'utf8');
    expect(bottle).toContain('mode: full');
    expect(bottle).toContain('Moving the tokenizer now — creating tokenizer.ts with the scan loop.');
    expect(renderCalls()).toHaveLength(1);
    expect(renderCalls()[0].body).toMatchObject({ contentSessionId: sid, transcript_path: transcriptPath, wait: true, requireCompaction: false });
  });

  it('gives the degraded pointer when only the database is left', async () => {
    const sessionDbId = store.createSDKSession(sid, 'app', 'Build the importer');
    store.saveUserPrompt(sid, 1, 'Build the importer', sessionDbId);
    const result = await sessionStart('compact');
    const context = result.hookSpecificOutput?.additionalContext ?? '';
    expect(context).toContain('It is a partial reconstruction');
    expect(context).not.toContain('The final assistant message in it was already delivered');
    expect(readFileSync(bottlePathFor(sid), 'utf8')).toContain('mode: reconstructed');
  });

  it('reuses the saved summary at SessionStart without generating another one', async () => {
    const sessionDbId = store.createSDKSession(sid, 'app', 'Build the importer');
    store.ensureMemorySessionIdRegistered(sessionDbId, `memory-${sid}`);
    store.storeSummary(`memory-${sid}`, 'app', {
      request: 'Build the importer', investigated: 'Read the format', learned: 'Keep the source read-only',
      completed: 'Preview works', next_steps: 'Continue with the import transaction', notes: null,
    }, 1);

    const result = await sessionStart('compact');
    expect(result.hookSpecificOutput?.additionalContext).toContain('Current task: Continue with the import transaction');
    const bottle = readFileSync(bottlePathFor(sid), 'utf8');
    expect(bottle).toContain('Preview works');
    expect(bottle.match(/Session summary \(generated by MemIndex/g)).toHaveLength(1);
    expect(store.db.query('SELECT COUNT(*) AS n FROM session_summaries').get()).toEqual({ n: 1 });
    expect(calls.map(call => call.url)).toEqual([RENDER_BOTTLE_PATH]);
  });

  it('waits for a delayed PreCompact summary to be stored before the next SessionStart', async () => {
    const { summarizeHandler } = await import('../../src/cli/handlers/summarize.js');
    const { claudeCodeAdapter } = await import('../../src/cli/adapters/claude-code.js');
    const { HookSpool } = await import('../../src/shared/hook-spool.js');
    const { HookSpoolDrainer } = await import('../../src/services/worker/hook-spool-drain.js');
    const { HookSpoolRoutes } = await import('../../src/services/worker/http/routes/HookSpoolRoutes.js');
    const { setIngestContext } = await import('../../src/services/worker/http/shared.js');
    const { SessionMessageBuffer } = await import('../../src/services/worker/SessionMessageBuffer.js');
    const { settleHookSpoolNudges } = await import('../../src/cli/spool-hook-event.js');
    const sessionDbId = store.createSDKSession(sid, 'app', 'Build the importer');
    const memorySessionId = `memory-${sid}`;
    store.ensureMemorySessionIdRegistered(sessionDbId, memorySessionId);
    writeTranscript(transcriptPath, [userPrompt('Build the importer'), assistantText('Preview works; continue with the import transaction.')]);

    const buffer = new SessionMessageBuffer();
    const releaseGeneration = Promise.withResolvers<void>();
    const barrierReached = Promise.withResolvers<void>();
    let generation: Promise<void> | undefined;
    let generated = 0;
    setIngestContext({
      dbManager: { getSessionStore: () => store } as any,
      sessionManager: {
        getSession: () => undefined,
        replaySummaryJobs: () => [],
        getMessageBuffer: () => { barrierReached.resolve(); return buffer; },
        queueSummarize: (id: number, text: string) => {
          expect(text).toBe('Preview works; continue with the import transaction.');
          const messageId = buffer.enqueue(id, { type: 'summarize', last_assistant_message: text });
          generation = releaseGeneration.promise.then(() => {
            generated++;
            store.storeSummary(memorySessionId, 'app', {
              request: 'Build the importer', investigated: 'Read the format', learned: 'Keep the source read-only',
              completed: 'Preview works', next_steps: 'Continue with the import transaction', notes: null,
            }, 1);
            buffer.confirm(messageId, 'stored');
          });
          return messageId;
        },
      } as any,
      eventBroadcaster: { broadcastSummarizeQueued() {} } as any,
      ensureGeneratorRunning: async () => {},
    });
    const drainer = new HookSpoolDrainer(new HookSpool());
    new HookSpoolRoutes(drainer, { getSessionStore: () => store }).setupRoutes(app);
    forwardSpoolRequests = true;
    let hookReturned = false;
    const hook = summarizeHandler.execute({
      ...claudeCodeAdapter.normalizeInput({ session_id: sid, cwd: '/work/app', transcript_path: transcriptPath, hook_event_name: 'PreCompact' }),
      platform: 'claude-code',
    }).then(result => { hookReturned = true; return result; });

    try {
      expect(await Promise.race([
        barrierReached.promise.then(() => 'waiting for storage'),
        hook.then(() => 'returned before storage'),
      ])).toBe('waiting for storage');
      expect(hookReturned).toBe(false);
      expect(store.db.query('SELECT COUNT(*) AS n FROM session_summaries').get()).toEqual({ n: 0 });
      releaseGeneration.resolve();
      expect(await hook).toMatchObject({ continue: true, exitCode: 0 });
      expect(store.db.query('SELECT COUNT(*) AS n FROM session_summaries').get()).toEqual({ n: 1 });

      await summarizeHandler.execute({
        ...claudeCodeAdapter.normalizeInput({ session_id: sid, cwd: '/work/app', transcript_path: transcriptPath, hook_event_name: 'Stop' }),
        platform: 'claude-code',
      });
      await settleHookSpoolNudges();
      await drainer.requestDrain();
      await summarizeHandler.execute({
        ...claudeCodeAdapter.normalizeInput({ session_id: sid, cwd: '/work/app', transcript_path: transcriptPath, hook_event_name: 'PreCompact' }),
        platform: 'claude-code',
      });
      expect(generated).toBe(1);

      renameSync(transcriptPath, `${transcriptPath}.captured`);
      const result = await sessionStart('compact');
      expect(result.hookSpecificOutput?.additionalContext).toContain('Current task: Continue with the import transaction');
      const bottle = readFileSync(bottlePathFor(sid), 'utf8');
      expect(bottle).toContain('mode: reconstructed');
      expect(bottle).toContain('Preview works');
      expect(bottle.match(/Session summary \(generated by MemIndex/g)).toHaveLength(1);
      expect(generated).toBe(1);
      expect(store.db.query('SELECT COUNT(*) AS n FROM session_summaries').get()).toEqual({ n: 1 });
      expect(calls.map(call => call.url)).toEqual([RENDER_BOTTLE_PATH]);
    } finally {
      releaseGeneration.resolve();
      await hook;
      await settleHookSpoolNudges();
      await drainer.requestDrain();
      await generation;
      buffer.dispose(sessionDbId);
      forwardSpoolRequests = false;
    }
  });

  it('two SessionStarts for one compaction give the same pointer and one intact file', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    const [a, b] = await Promise.all([sessionStart('compact'), sessionStart('compact')]);
    expect(b.hookSpecificOutput?.additionalContext).toBe(a.hookSpecificOutput?.additionalContext ?? '');
    expect(readdirSync(bottlesDir()).filter(name => name.includes(sid))).toEqual([`${sid}.md`]);
    expect(readFileSync(bottlePathFor(sid), 'utf8')).toContain('Moving the tokenizer now');
  });
});

describe('Endless Mode never leaves SessionStart worse off', () => {
  async function todaysResult() {
    endlessSetting = 'false';
    const result = await sessionStart('compact');
    endlessSetting = 'true';
    calls.length = 0;
    return result;
  }

  it('injects today\'s timeline when the render fails', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    workerMode = 'render-fails';
    const baseline = await todaysResult();
    const result = await sessionStart('compact');
    expect(result.hookSpecificOutput?.additionalContext).toBe(TIMELINE);
    expect(result).toEqual(baseline);
    expect(calls.map(call => call.url)[0]).toBe(RENDER_BOTTLE_PATH);
  });

  it('with the worker down, exits 0 and answers exactly as before', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    workerMode = 'down';
    const baseline = await todaysResult();
    const result = await sessionStart('compact');
    expect(result).toEqual(baseline);
    expect(result.exitCode ?? 0).toBe(0);
  });

  it('asks for nothing when the setting is off', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    endlessSetting = 'false';
    const result = await sessionStart('compact');
    expect(renderCalls()).toEqual([]);
    expect(result.hookSpecificOutput?.additionalContext).toBe(TIMELINE);
    expect(existsSync(bottlePathFor(sid))).toBe(false);
  });

  it('a fresh session (startup) is unchanged', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    const result = await sessionStart('startup');
    expect(renderCalls()).toEqual([]);
    expect(result.hookSpecificOutput?.additionalContext).toBe(TIMELINE);
  });
});

describe('Endless Mode on /clear', () => {
  it('archives the old session\'s bottle and injects no pointer', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    await sessionStart('compact');
    const bottlePath = bottlePathFor(sid);
    expect(existsSync(bottlePath)).toBe(true);
    calls.length = 0;

    const { sessionEndHandler } = await import('../../src/cli/handlers/session-end.js');
    const ended = await sessionEndHandler.execute({ sessionId: sid, cwd: '/work/app', platform: 'claude-code', reason: 'clear' });
    expect(ended.exitCode ?? 0).toBe(0);
    expect(existsSync(bottlePath)).toBe(false);
    const archived = readdirSync(join(bottlesDir(), 'archive')).filter(name => name.endsWith(`-${sid}.md`));
    expect(archived).toHaveLength(1);

    const result = await sessionStart('clear', '99999999-2222-4333-8444-555555555555');
    expect(renderCalls()).toEqual([]);
    expect(result.hookSpecificOutput?.additionalContext).toBe(TIMELINE);
  });

  it('leaves the bottle alone when a session ends any other way', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    await sessionStart('compact');
    const { sessionEndHandler } = await import('../../src/cli/handlers/session-end.js');
    await sessionEndHandler.execute({ sessionId: sid, cwd: '/work/app', platform: 'claude-code', reason: 'prompt_input_exit' });
    expect(existsSync(bottlePathFor(sid))).toBe(true);
  });
});

describe('Endless Mode on resume', () => {
  it('adds nothing when the resumed session was never compacted (keeps the prompt cache)', async () => {
    writeTranscript(transcriptPath, [userPrompt('Hello'), assistantText('Hi. What are we building?')]);
    const result = await sessionStart('resume');
    expect(result).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: '' }, exitCode: 0 });
    expect(calls.map(call => call.url)).toEqual([RENDER_BOTTLE_PATH]);
    expect(renderCalls()[0].body).toMatchObject({ requireCompaction: true });
    expect(existsSync(bottlePathFor(sid))).toBe(false);
  });

  it('points a resumed session that was compacted at its bottle', async () => {
    writeTranscript(transcriptPath, midTurnCompactedSession());
    const result = await sessionStart('resume');
    expect(result.hookSpecificOutput?.additionalContext).toContain(bottlePathFor(sid));
    expect(calls.map(call => call.url)).toEqual([RENDER_BOTTLE_PATH]);
  });
});

describe('Endless Mode pointer for a long record', () => {
  it('asks for the end first instead of the whole file', async () => {
    const { buildBottlePointer } = await import('../../src/cli/handlers/endless-mode.js');
    const long = buildBottlePointer({ bottlePath: '/x/b.md', mode: 'full', lineCount: 5000, tailStartLine: 4201 });
    expect(long).toContain('Read from line 4201 to the end first (offset 4201)');
    const short = buildBottlePointer({ bottlePath: '/x/b.md', mode: 'full', lineCount: 40, tailStartLine: 1 });
    expect(short).toContain('short enough to read in one go');
    expect(short).not.toContain('offset');
  });

  it('puts the end of a long record inline, cut at a turn and under the cap', async () => {
    const { readRecordEnd, buildBottlePointer, INLINE_RECORD_MAX_CHARS } = await import('../../src/cli/handlers/endless-mode.js');
    const turns = Array.from({ length: 400 }, (_, i) =>
      `**${i % 2 ? 'Assistant' : 'User'}** (2026-10-28 22:${String(i % 60).padStart(2, '0')})\nTurn ${i}: ${'w'.repeat(120)}\n`);
    const recordPath = join(makeTempDir('long-record'), 'b.md');
    writeFileSync(recordPath, `# Session bottle — x\nmode: full\n\n${turns.join('\n')}\n**Assistant** (2026-10-28 23:06)\nThe last thing said.\n\n---\n`);

    const end = readRecordEnd(recordPath)!;
    expect(end.length).toBeLessThanOrEqual(INLINE_RECORD_MAX_CHARS);
    expect(end).toMatch(/^\*\*(User|Assistant)\*\* \(/);
    expect(end).toContain('The last thing said.');
    expect(end).not.toContain('Turn 0:');

    const context = buildBottlePointer({ bottlePath: recordPath, mode: 'full', lineCount: 1200, tailStartLine: 900 }, end);
    expect(context).toStartWith('# [memindex] Endless Mode — session continuation');
    expect(context).toContain(`    ${recordPath}  (1200 lines)`);
    expect(context).toContain('Do not repeat it or redo work it describes as done');
    expect(context).toEndWith('The last thing said.\n\n---\n</session-record-end>');
    expect(context.length).toBeLessThan(INLINE_RECORD_MAX_CHARS + 1_500);
  });

  it('keeps the heading of a final message longer than the cap and marks the cut', async () => {
    const { readRecordEnd, INLINE_RECORD_MAX_CHARS, CUT_MESSAGE_MARKER } = await import('../../src/cli/handlers/endless-mode.js');
    const recordPath = join(makeTempDir('huge-turn'), 'b.md');
    const reply = `${'word '.repeat(3_000)}and the very end.`;
    writeFileSync(recordPath, `# Session bottle — z\r\n\r\n**User** (2026-10-28 22:00)\r\nGo\r\n\r\n**Assistant**\r\n${reply}\r\n`);
    const end = readRecordEnd(recordPath)!;
    expect(end.length).toBeLessThanOrEqual(INLINE_RECORD_MAX_CHARS);
    expect(end).toStartWith(`**Assistant**\n${CUT_MESSAGE_MARKER}\nword `);
    expect(end).toEndWith('and the very end.');
    expect(end).not.toContain('\r');
  });

  it('cuts at a heading without a timestamp', async () => {
    const { readRecordEnd } = await import('../../src/cli/handlers/endless-mode.js');
    const recordPath = join(makeTempDir('untimed'), 'b.md');
    writeFileSync(recordPath, `${'x'.repeat(9_000)}\n\n**User**\nWhere were we?\n\n**Assistant**\nOn step 3.\n`);
    expect(readRecordEnd(recordPath)).toBe('**User**\nWhere were we?\n\n**Assistant**\nOn step 3.');
  });

  it('a quoted closing tag in the record cannot end the excerpt early', async () => {
    const { buildBottlePointer, INLINE_RECORD_MAX_CHARS, RECORD_END_TAG } = await import('../../src/cli/handlers/endless-mode.js');
    const quoted = `**User**\nWhat does ${RECORD_END_TAG} do?\n\n**Assistant**\n${'z'.repeat(INLINE_RECORD_MAX_CHARS - 60)}`;
    const context = buildBottlePointer({ bottlePath: '/x/b.md', mode: 'full', lineCount: 900, tailStartLine: 700, currentTask: 'Finish the importer' }, quoted);
    expect(context.split(RECORD_END_TAG)).toHaveLength(2);
    expect(context).toEndWith(RECORD_END_TAG);
  });

  it('keeps a short record whole and falls back to the pointer when the record cannot be read', async () => {
    const { readRecordEnd, buildBottlePointer } = await import('../../src/cli/handlers/endless-mode.js');
    const recordPath = join(makeTempDir('short-record'), 'b.md');
    writeFileSync(recordPath, '# Session bottle — y\n\n**User** (2026-10-28 22:00)\nHello\n');
    expect(readRecordEnd(recordPath)).toBe('# Session bottle — y\n\n**User** (2026-10-28 22:00)\nHello');

    const missing = readRecordEnd(join(makeTempDir('no-record'), 'gone.md'));
    expect(missing).toBeNull();
    expect(buildBottlePointer({ bottlePath: '/x/gone.md', mode: 'full', lineCount: 40, tailStartLine: 1 }, missing))
      .toContain('Before doing anything else, Read this file');
  });

  it('starts the first read where the last 60,000 characters begin', async () => {
    const { tailStartLine, BOTTLE_FIRST_READ_CHARS } = await import('../../src/services/endless/BottleService.js');
    expect(tailStartLine(['a', 'b', 'c'])).toBe(1);
    const lines = Array.from({ length: 1000 }, () => 'x'.repeat(199));
    const start = tailStartLine(lines);
    const tail = lines.slice(start - 1);
    expect(tail.join('\n').length).toBeLessThanOrEqual(BOTTLE_FIRST_READ_CHARS);
    expect(lines.slice(start - 2).join('\n').length + 1).toBeGreaterThan(BOTTLE_FIRST_READ_CHARS);
    expect(tailStartLine(['short', 'y'.repeat(BOTTLE_FIRST_READ_CHARS * 2), '', '---', ''])).toBe(2);
  });
});
