import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { saveMemory } from '../../src/services/memory/save-memory.js';
import { buildReviewNote } from '../../src/services/review-import/note.js';
import { buildNote } from '../../src/services/jira-import/note.js';
import { importJiraTickets, type NoteSink } from '../../src/services/jira-import/importer.js';
import { importReviewRulings } from '../../src/services/review-import/importer.js';
import { versionOf } from '../../src/services/review-import/note.js';
import { JiraImportState } from '../../src/services/jira-import/state.js';
import type { JiraClient } from '../../src/services/jira-import/jira-client.js';
import type { GitHubClient } from '../../src/services/review-import/github-client.js';
import { ANSWERED } from './review-fixtures.js';
import { issue, SITE } from './jira-fixtures.js';

let dir: string;
let store: SessionStore;
let manager: any;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imported-note-display-'));
  store = new SessionStore(join(dir, 'notes.db'));
  manager = { getConnection: () => store.db, getSessionStore: () => store, getCloudSync: () => null, getChromaSync: () => null };
});
afterEach(() => { store.close(); removeTree(dir, tmpdir()); });
const pr = { id: 'pr', number: 81, title: 'Cache fixes', url: 'https://github.com/demo/app/pull/81', updatedAt: '2026-11-01', threads: [] };
const point = 'Keep the last good result when the request fails.';
const badge = '<a href="#"><img alt="P2" src="https://example.com/badge.png"></a>';
const body = `${badge} **[P2] ${point}**\n\n![Greptile](https://example.com/logo.png)\nPowered by Greptile`;
const thread = { ...ANSWERED, comments: { nodes: [{ ...ANSWERED.comments.nodes[0], body }, ANSWERED.comments.nodes[1]] } };
const row = (id: number) => store.db.query(`SELECT o.title, o.subtitle, o.narrative, s.platform_source FROM observations o
  JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id WHERE o.id = ?`).get(id) as any;
const sink: NoteSink = { async write(note) {
  const saved = saveMemory(manager, 'demo', { ...note, project: String(note.metadata.project), upsert: true });
  return { id: String(saved.id), status: 'updated' in saved ? 'updated' : 'created' };
} };

describe('imported note presentation', () => {
  it('removes review markup and bot badges while keeping the actual point', () => {
    const note = buildReviewNote('demo/app', 'demo', pr, thread);
    expect(note.title).toContain(point);
    expect(note.title).not.toMatch(/<|!\[|P2|greptile/i);
    expect(note.text).toContain(`> ${point}`);
    expect(note.text).not.toMatch(/<[^>]+>|!\[|P2|Powered by Greptile/i);
  });
  it('uses the first meaningful reply when the opening comment is only branding', () => {
    const empty = { ...thread, comments: { nodes: [{ ...thread.comments.nodes[0], body: `${badge} Greptile` }, { ...thread.comments.nodes[1], body: point }] } };
    expect(buildReviewNote('demo/app', 'demo', pr, empty).title).toContain(point);
  });
  it('gives review and Jira notes a content subtitle and their actual source', () => {
    const review = buildReviewNote('demo/app', 'demo', pr, thread);
    const saved = saveMemory(manager, 'demo', review);
    expect(row(saved.id)).toMatchObject({ subtitle: point, platform_source: 'github-review' });
    const ticket = buildNote(issue(1, '2026-11-01', { description: 'Preserve cached results. Explain failures clearly.' }) as any, SITE, []);
    const jira = saveMemory(manager, 'demo', ticket);
    expect(row(jira.id)).toMatchObject({ subtitle: 'Preserve cached results.', platform_source: 'jira' });
  });
  it('summarizes manual text as one bounded line and preserves known chat platforms', () => {
    const saved = saveMemory(manager, 'demo', { text: 'Use the shared client.\nMore details follow.' });
    expect(row(saved.id).subtitle).toBe('Use the shared client.');
    const long = saveMemory(manager, 'demo', { text: 'word '.repeat(100) });
    expect(row(long.id).subtitle.length).toBeLessThanOrEqual(160);
    for (const platform of ['codex', 'gemini-cli']) {
      const chat = saveMemory(manager, 'demo', { text: `A note from ${platform}.`, metadata: { source: 'chat-import', platformSource: platform } });
      expect(row(chat.id).platform_source).toBe(platform);
    }
  });
  it('repairs an existing imported note in place without changing other manual notes', () => {
    const note = buildReviewNote('demo/app', 'demo', pr, thread);
    const old = saveMemory(manager, 'demo', { ...note, title: 'Old raw title', metadata: { ...note.metadata, source: undefined, platformSource: undefined } });
    const manual = saveMemory(manager, 'demo', { text: 'A separate manual memory.' });
    store.db.run("UPDATE observations SET subtitle = 'Manual memory' WHERE id = ?", [old.id]);
    const saved = saveMemory(manager, 'demo', { ...note, upsert: true });
    expect(saved).toMatchObject({ id: old.id, updated: true });
    expect(row(old.id)).toMatchObject({ title: note.title, subtitle: point, platform_source: 'github-review', narrative: note.text });
    expect(row(manual.id).platform_source).toBe('claude');
  });
  it('refreshes unchanged Jira notes from the previous import format once', async () => {
    const ticket = issue(1, '2026-11-01');
    const note = buildNote(ticket as any, SITE, []);
    const old = saveMemory(manager, 'demo', { ...note, metadata: { ...note.metadata, source: undefined, platformSource: undefined } });
    const state = JiraImportState.open(dir, 'jira');
    state.set(ticket.key, { id: String(old.id), updated: ticket.fields.updated });
    const client = { checkLogin: async () => {}, search: async () => [ticket], newestComments: async () => [], clean: (s: string) => s, site: SITE } as unknown as JiraClient;
    const result = await importJiraTickets(client, sink, state, { projectKey: 'DEMO', dryRun: false });
    expect(result).toMatchObject({ updated: 1, unchanged: 0, failed: 0 });
    expect(row(old.id).platform_source).toBe('jira');
    expect(await importJiraTickets(client, sink, state, { projectKey: 'DEMO', dryRun: false })).toMatchObject({ updated: 0, unchanged: 1 });
  });
  it('refreshes unchanged review notes from the previous import format once', async () => {
    const note = buildReviewNote('demo/app', 'demo', pr, thread);
    const old = saveMemory(manager, 'demo', { ...note, title: 'Old raw title', metadata: { ...note.metadata, source: undefined, platformSource: undefined } });
    const state = JiraImportState.open(dir, 'review');
    state.set(thread.id, { id: String(old.id), updated: versionOf(thread) });
    const client = { async *pullRequests() { yield { ...pr, threads: [thread] }; }, clean: (s: string) => s } as unknown as GitHubClient;
    const options = { owner: 'demo', name: 'app', project: 'demo', dryRun: false };
    expect(await importReviewRulings(client, sink, state, options)).toMatchObject({ updated: 1, unchanged: 0, failed: 0 });
    expect(row(old.id)).toMatchObject({ title: note.title, subtitle: point, platform_source: 'github-review' });
    expect(await importReviewRulings(client, sink, state, options)).toMatchObject({ updated: 0, unchanged: 1 });
  });
});

it('sends a content subtitle and source for hosted creates and updates', async () => {
  const { serverSink } = await import('../../src/services/jira-import/sinks.js');
  const note = buildReviewNote('demo/app', 'demo', pr, thread);
  const creates: any[] = [];
  const edits: any[] = [];
  const hosted = serverSink({
    addObservation: async (input: any) => { creates.push(input); return { memory: { id: 'note-1' } }; },
    updateObservation: async (_id: string, input: any) => { edits.push(input); return {}; },
    deleteObservation: async () => ({}),
  } as any, 'project-1');
  await hosted.write(note);
  await hosted.write(note, { id: 'note-1', updated: 'old' });
  expect(creates[0].fields.subtitle).toBe(point);
  expect(creates[0].metadata.platformSource).toBe('github-review');
  expect(edits[0].subtitle).toBe(point);
  expect(edits[0].metadata.platformSource).toBe('github-review');
});

it('keeps code and meaningful reviewer wording while removing reference badges', () => {
  const text = `${point}\n\n![P1][severity]\n[severity]: https://example.com/p1.png\n\nGreptile should not retry a request with an expired token.\n\n\`\`\`ts\nconst result = count * 2;\n\`\`\``;
  const note = buildReviewNote('demo/app', 'demo', pr, { ...thread, comments: { nodes: [{ ...thread.comments.nodes[0], body: text }] } });
  expect(note.text).toContain('Greptile should not retry a request with an expired token.');
  expect(note.text).toContain('const result = count * 2;');
  expect(note.text).toContain('```ts');
  expect(note.text).not.toContain('[severity]');
});

it('preserves type parameters and JSX inside quoted code examples', () => {
  const code = 'Use `Promise<Result>` so failures stay typed.\n\n```tsx\n<Button>Save</Button>\n```';
  const note = buildReviewNote('demo/app', 'demo', pr, { ...thread, comments: { nodes: [{ ...thread.comments.nodes[0], body: code }] } });
  expect(note.text).toContain('`Promise<Result>`');
  expect(note.text).toContain('> <Button>Save</Button>');
});

it('preserves an imported source when its repaired note arrives on another device', async () => {
  const { SyncApply } = await import('../../src/services/sync/SyncApply.js');
  const destination = new SessionStore(':memory:');
  try {
    const apply = new SyncApply(destination.db, { deviceId: 'destination' });
    let sequence = 0;
    for (const source of ['jira', 'github-review']) {
      const note = saveMemory(manager, 'demo', { text: point, title: `Imported ${source}`, metadata: { source, platformSource: source } });
      const body = store.db.query('SELECT * FROM observations WHERE id = ?').get(note.id) as any;
      const op = { seq: String(++sequence), kind: 'observation' as const, origin_device: 'origin', origin_id: String(note.id), rev: '1', body: JSON.stringify(body), server_ts: 1 };
      expect(apply.applyOps([op]).applied).toBe(1);
      const platform = () => (destination.db.query('SELECT platform_source FROM sdk_sessions WHERE memory_session_id = ?').get(body.memory_session_id) as any).platform_source;
      expect(platform()).toBe(source);
      destination.db.run("UPDATE sdk_sessions SET platform_source = 'claude' WHERE memory_session_id = ?", [body.memory_session_id]);
      expect(apply.applyOps([{ ...op, seq: String(++sequence), rev: '2' }]).applied).toBe(1);
      expect(platform()).toBe(source);
    }
  } finally { destination.close(); }
});

it('keeps tilde-fenced review examples intact', () => {
  const code = 'Keep typed results.\n\n~~~tsx\n<Button count={2 ** 3}>Save</Button>\n~~~';
  const note = buildReviewNote('demo/app', 'demo', pr, { ...thread, comments: { nodes: [{ ...thread.comments.nodes[0], body: code }] } });
  expect(note.text).toContain('> <Button count={2 ** 3}>Save</Button>');
});

it('ends a bold review heading before the explanation that follows it', () => {
  const heading = `${badge} **Caption promises a missing film**\n\nClearing the video leaves the page promising a film it no longer shows.`;
  const thread = { ...ANSWERED, comments: { nodes: [{ ...ANSWERED.comments.nodes[0], body: heading }, ...ANSWERED.comments.nodes.slice(1)] } };
  const note = buildReviewNote('demo/app', 'app', pr, thread as typeof ANSWERED);
  expect(note.title).toContain(': Caption promises a missing film. (PR #81)');
  expect(note.title).not.toContain('film Clearing');
});

it('skips section labels when it previews an imported Jira ticket', () => {
  const ticket = buildNote(issue(2, '2026-11-01', { description: '## User Story\nAs a buyer, I want a page for my kind of work.\n\n## Context\nAsked for on launch day.' }) as any, SITE, []);
  const saved = saveMemory(manager, 'demo', ticket);
  expect(row(saved.id).subtitle).toBe('As a buyer, I want a page for my kind of work.');
});

it('previews the reviewer explanation, not the heading the title already shows', () => {
  const heading = `${badge} **Caption promises a missing film**\n\nClearing the video leaves the page promising a film it no longer shows.`;
  const thread = { ...ANSWERED, comments: { nodes: [{ ...ANSWERED.comments.nodes[0], body: heading }, ...ANSWERED.comments.nodes.slice(1)] } };
  const saved = saveMemory(manager, 'app', buildReviewNote('demo/app', 'app', pr, thread as typeof ANSWERED));
  expect(row(saved.id).subtitle).toBe('Clearing the video leaves the page promising a film it no longer shows.');
});
