import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import { once } from 'events';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { renderBottleForSession } from '../../src/services/endless/BottleService.js';
import { BottleRoutes } from '../../src/services/worker/http/routes/BottleRoutes.js';
import { archiveBottle, bottlePathFor, bottlesDir, isInsideBottlesDir } from '../../src/shared/bottle-files.js';
import { cwdToDashed } from '../../src/services/context/ObservationCompiler.js';
import { paths } from '../../src/shared/paths.js';
import {
  SESSION_ID,
  assistantText,
  makeTempDir,
  midTurnCompactedSession,
  userPrompt,
  writeTranscript,
} from './transcript-fixture.js';

let store: SessionStore;
let dataDir: string;
let claudeConfigDir: string;

function seedSession(): void {
  const sessionDbId = store.createSDKSession(SESSION_ID, 'app', 'Refactor the parser into two modules');
  store.updateMemorySessionId(sessionDbId, 'mem-endless-1');
  store.saveUserPrompt(SESSION_ID, 1, 'Refactor the parser into two modules', sessionDbId);
  store.saveUserPrompt(SESSION_ID, 2, 'Good. Now move the tokenizer into tokenizer.ts', sessionDbId);
  const observation = (title: string, narrative: string) => ({
    type: 'change', title, subtitle: null, facts: [], narrative, concepts: [], files_read: [], files_modified: [],
  });
  store.storeObservation('mem-endless-1', 'app', observation('Read parser.ts', 'Found tokenizing and tree building.'), 1);
  store.storeObservation('mem-endless-1', 'app', observation('Created tokenizer.ts', 'Scan loop moved out.'), 2);
  store.storeSummary('mem-endless-1', 'app', {
    request: 'Split the parser', investigated: 'parser.ts', learned: 'Two concerns',
    completed: 'Tokenizer started', next_steps: 'Finish moving the tokenizer', notes: null,
  }, 2);
}

beforeEach(() => {
  store = new SessionStore(':memory:');
  dataDir = makeTempDir('service-data');
  claudeConfigDir = makeTempDir('service-claude');
});

afterEach(() => {
  store.close();
});

describe('renderBottleForSession', () => {
  it('writes a full bottle from the transcript, readable only by this user', async () => {
    seedSession();
    const transcriptPath = writeTranscript(join(claudeConfigDir, 'projects', '-work-app', `${SESSION_ID}.jsonl`), midTurnCompactedSession());
    const outcome = await renderBottleForSession(store, { contentSessionId: SESSION_ID, transcriptPath }, { dataDir, claudeConfigDir });

    expect(outcome.status).toBe('rendered');
    if (outcome.status !== 'rendered') return;
    expect(outcome.mode).toBe('full');
    expect(outcome.bottlePath).toBe(bottlePathFor(SESSION_ID, dataDir));
    const markdown = readFileSync(outcome.bottlePath, 'utf8');
    expect(outcome.lineCount).toBe(markdown.split('\n').length);
    expect(markdown).toContain('Moving the tokenizer now — creating tokenizer.ts with the scan loop.');
    expect(markdown).toMatch(/\[#\d+\] Created tokenizer\.ts — Scan loop moved out/);
    if (process.platform !== 'win32') expect(statSync(outcome.bottlePath).mode & 0o777).toBe(0o600);
  });

  it('renders the same file twice without leaving anything behind (double SessionStart)', async () => {
    seedSession();
    const transcriptPath = writeTranscript(join(claudeConfigDir, 'projects', '-work-app', `${SESSION_ID}.jsonl`), midTurnCompactedSession());
    const request = { contentSessionId: SESSION_ID, transcriptPath };
    const [first, second] = await Promise.all([
      renderBottleForSession(store, request, { dataDir, claudeConfigDir, nowMs: 1_000 }),
      renderBottleForSession(store, request, { dataDir, claudeConfigDir, nowMs: 1_000 }),
    ]);
    expect(first).toEqual(second);
    expect(readdirSync(bottlesDir(dataDir))).toEqual([`${SESSION_ID}.md`]);
  });

  it('finds the transcript by Claude Code\'s own layout when the hook gave no path', async () => {
    writeTranscript(join(claudeConfigDir, 'projects', cwdToDashed('/work/my_app'), `${SESSION_ID}.jsonl`), [
      userPrompt('Hello there', '/work/my_app'),
      assistantText('Hi. What are we building?'),
    ]);
    const outcome = await renderBottleForSession(store, { contentSessionId: SESSION_ID, cwd: '/work/my_app' }, { dataDir, claudeConfigDir });
    expect(outcome.status === 'rendered' && outcome.mode).toBe('full');
  });

  it('falls back to a reconstructed bottle from the database when the transcript is gone', async () => {
    seedSession();
    const outcome = await renderBottleForSession(store, {
      contentSessionId: SESSION_ID,
      transcriptPath: join(claudeConfigDir, 'projects', '-work-app', `${SESSION_ID}.jsonl`),
    }, { dataDir, claudeConfigDir });

    expect(outcome.status === 'rendered' && outcome.mode).toBe('reconstructed');
    if (outcome.status !== 'rendered') return;
    const markdown = readFileSync(outcome.bottlePath, 'utf8');
    expect(markdown).toContain('mode: reconstructed — assistant messages not preserved');
    expect(markdown).toContain('Good. Now move the tokenizer into tokenizer.ts');
    expect(markdown).toContain('> **Next steps:** Finish moving the tokenizer');
    expect(markdown).not.toContain('**Assistant**');
    expect(outcome.currentTask).toBe('Finish moving the tokenizer');
  });

  it('reports nothing to render, and writes nothing, for an unknown session', async () => {
    const outcome = await renderBottleForSession(store, { contentSessionId: SESSION_ID }, { dataDir, claudeConfigDir });
    expect(outcome).toEqual({ status: 'skipped', reason: 'nothing_to_render' });
    expect(existsSync(bottlePathFor(SESSION_ID, dataDir))).toBe(false);
  });

  it('on resume renders only a session that was compacted', async () => {
    seedSession();
    const transcriptPath = join(claudeConfigDir, 'projects', '-work-app', `${SESSION_ID}.jsonl`);
    writeTranscript(transcriptPath, [userPrompt('Hello'), assistantText('Hi.')]);
    const plain = await renderBottleForSession(store, { contentSessionId: SESSION_ID, transcriptPath, requireCompaction: true }, { dataDir, claudeConfigDir });
    expect(plain).toEqual({ status: 'skipped', reason: 'not_compacted' });

    writeTranscript(transcriptPath, midTurnCompactedSession());
    const compacted = await renderBottleForSession(store, { contentSessionId: SESSION_ID, transcriptPath, requireCompaction: true }, { dataDir, claudeConfigDir });
    expect(compacted.status).toBe('rendered');
  });

  it('on resume treats an existing bottle as proof of compaction when the transcript is gone', async () => {
    seedSession();
    const missing = join(claudeConfigDir, 'projects', '-work-app', `${SESSION_ID}.jsonl`);
    const none = await renderBottleForSession(store, { contentSessionId: SESSION_ID, transcriptPath: missing, requireCompaction: true }, { dataDir, claudeConfigDir });
    expect(none).toEqual({ status: 'skipped', reason: 'not_compacted' });

    mkdirSync(bottlesDir(dataDir), { recursive: true });
    writeFileSync(bottlePathFor(SESSION_ID, dataDir), 'earlier record');
    const outcome = await renderBottleForSession(store, { contentSessionId: SESSION_ID, transcriptPath: missing, requireCompaction: true }, { dataDir, claudeConfigDir });
    expect(outcome.status === 'rendered' && outcome.mode).toBe('reconstructed');
  });
});

describe('bottle archive (/clear)', () => {
  it('moves the bottle into the archive and keeps its contents', () => {
    const path = bottlePathFor(SESSION_ID, dataDir);
    mkdirSync(bottlesDir(dataDir), { recursive: true });
    writeFileSync(path, 'record');
    const archived = archiveBottle(SESSION_ID, { dataDir, nowMs: Date.parse('2026-10-17T12:00:00.000Z') })!;
    expect(archived).toBe(join(bottlesDir(dataDir), 'archive', `2026-10-17T12-00-00-000Z-${SESSION_ID}.md`));
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(archived, 'utf8')).toBe('record');
    expect(archiveBottle(SESSION_ID, { dataDir })).toBeNull();
  });

  it('refuses session ids that could leave the folder', () => {
    expect(() => bottlePathFor('../escape', dataDir)).toThrow();
    expect(archiveBottle('../../etc/passwd', { dataDir })).toBeNull();
    expect(isInsideBottlesDir(join(bottlesDir(dataDir), 'archive', 'x.md'), dataDir)).toBe(true);
    expect(isInsideBottlesDir(join(dataDir, 'settings.json'), dataDir)).toBe(false);
  });
});

describe('POST /api/sessions/render-bottle', () => {
  async function withRoute<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
    const app = express();
    app.use(express.json());
    new BottleRoutes({ getSessionStore: () => store } as any, { dataDir, claudeConfigDir }).setupRoutes(app);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      return await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }

  const post = (baseUrl: string, body: unknown) => fetch(`${baseUrl}/api/sessions/render-bottle`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  it('renders before answering when asked to wait', async () => {
    seedSession();
    await withRoute(async baseUrl => {
      const response = await post(baseUrl, { contentSessionId: SESSION_ID, wait: true });
      expect(response.status).toBe(200);
      const body = await response.json() as { status: string; bottlePath: string; mode: string };
      expect(body.status).toBe('rendered');
      expect(body.mode).toBe('reconstructed');
      expect(existsSync(body.bottlePath)).toBe(true);
    });
  });

  it('queues the render otherwise', async () => {
    seedSession();
    await withRoute(async baseUrl => {
      const response = await post(baseUrl, { contentSessionId: SESSION_ID });
      expect(await response.json()).toEqual({ status: 'queued' });
      const path = bottlePathFor(SESSION_ID, dataDir);
      for (let i = 0; i < 100 && !existsSync(path); i++) await Bun.sleep(20);
      expect(existsSync(path)).toBe(true);
    });
  });

  it('refuses a transcript path that is not the session\'s own transcript', async () => {
    await withRoute(async baseUrl => {
      const response = await post(baseUrl, { contentSessionId: SESSION_ID, transcript_path: '/etc/passwd', wait: true });
      expect(response.status).toBe(400);
    });
  });

  it('refuses a session id that is not a plain id', async () => {
    await withRoute(async baseUrl => {
      const response = await post(baseUrl, { contentSessionId: '../../x', wait: true });
      expect(response.status).toBe(400);
    });
  });

  it('answers disabled, and writes nothing, when Endless Mode is turned off', async () => {
    seedSession();
    const settingsPath = paths.settings();
    const before = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8') : null;
    writeFileSync(settingsPath, JSON.stringify({ MEMINDEX_ENDLESS_MODE_ENABLED: 'false' }));
    try {
      await withRoute(async baseUrl => {
        const response = await post(baseUrl, { contentSessionId: SESSION_ID, wait: true });
        expect(await response.json()).toEqual({ status: 'disabled' });
        expect(existsSync(bottlePathFor(SESSION_ID, dataDir))).toBe(false);
      });
    } finally {
      if (before === null) rmSync(settingsPath, { force: true });
      else writeFileSync(settingsPath, before);
    }
  });
});
