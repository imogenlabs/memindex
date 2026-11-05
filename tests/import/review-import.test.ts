import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { removeTree } from '../../src/shared/safe-remove.js';
import { ImportDeclinedError, type NoteSink, type WriteOutcome } from '../../src/services/jira-import/importer.js';
import type { ImportNote } from '../../src/services/jira-import/note.js';
import { JiraImportState } from '../../src/services/jira-import/state.js';
import { serverSink, workerSink } from '../../src/services/jira-import/sinks.js';
import { GitHubClient, GitHubError, parseRepo, readGitHubToken } from '../../src/services/review-import/github-client.js';
import { importReviewRulings } from '../../src/services/review-import/importer.js';
import { buildReviewNote, isRuling, ruleOf, versionOf } from '../../src/services/review-import/note.js';
import { defaultProject, formatReviewReport, parseReviewArgs } from '../../src/npx-cli/commands/review-import.js';
import { ANSWERED, BOT_ONLY_OPEN, EXTRA_THREAD, OPEN_QUESTION, PR_181, PR_182, REPO, RESOLVED, TOKEN, prsPage } from './review-fixtures.js';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function fakeGitHub(handler: (body: { query: string; variables: any }, call: number) => Response | Promise<Response>) {
  const calls: Array<{ url: string; headers: Headers; body: any }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, headers: new Headers(init.headers), body });
    return handler(body, calls.length);
  }) as unknown as typeof fetch;
  return { client: new GitHubClient(TOKEN, fetchImpl, { sleep: async () => {} }), calls };
}

const standardRepo = (threads182: unknown[] = [BOT_ONLY_OPEN, ANSWERED, RESOLVED]) => (body: { variables: any }) =>
  json(prsPage([PR_182(threads182), PR_181([OPEN_QUESTION])], false));

function memorySink() {
  const notes = new Map<string, ImportNote>();
  let next = 1;
  const sink: NoteSink = {
    write: mock(async (note: ImportNote): Promise<WriteOutcome> => {
      const same = [...notes].find(([, n]) => n.metadata.sourceFingerprint === note.metadata.sourceFingerprint);
      if (same) { notes.set(same[0], note); return { id: same[0], status: 'updated' }; }
      const id = String(next++);
      notes.set(id, note);
      return { id, status: 'created' };
    }),
  };
  return { sink, notes };
}

let dataDir: string;
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'memindex-reviews-')); });
afterEach(() => { removeTree(dataDir, tmpdir()); });

const options = { owner: 'imogenlabs', name: 'memindex', project: 'imogenlabs/memindex', dryRun: false };
const openState = () => JiraImportState.open(dataDir, 'worker:test|github:imogenlabs/memindex', 'review-import-state.json');

describe('what counts as a ruling', () => {
  it('needs a person, and either a resolution or an answer', () => {
    expect(isRuling(BOT_ONLY_OPEN)).toBe(false);
    expect(isRuling(OPEN_QUESTION)).toBe(false);
    expect(isRuling(ANSWERED)).toBe(true);
    expect(isRuling(RESOLVED)).toBe(true);
  });
  it('needs a person to have answered an unresolved thread, not a bot', () => {
    const botReply = { ...OPEN_QUESTION, comments: { nodes: [...OPEN_QUESTION.comments.nodes, { ...ANSWERED.comments.nodes[0] }] } };
    expect(isRuling(botReply)).toBe(false);
    expect(isRuling({ ...botReply, isResolved: true })).toBe(true);
  });
  it('ignores a resolved thread with nothing in it', () => {
    expect(isRuling({ ...RESOLVED, comments: { nodes: [{ ...RESOLVED.comments.nodes[0], body: 'lgtm' }] } })).toBe(false);
  });
  it('boils a comment down to its first sentence without labels, code or scores', () => {
    expect(ruleOf(ANSWERED.comments.nodes[0].body!)).toBe('Treat a failed branch listing as incomplete, not just an expired deadline.');
    expect(ruleOf('x'.repeat(300)).length).toBeLessThanOrEqual(80);
  });
});

describe('the note', () => {
  const pr = { id: 'PR_182', number: 182, title: 'Branch promotion', url: 'https://github.com/imogenlabs/memindex/pull/182', updatedAt: '2026-11-05T01:00:00Z', threads: [] };
  it('is a decision about the file, quoted under an untrusted banner, with the pull request link', () => {
    const note = buildReviewNote(REPO, REPO, pr, ANSWERED);
    expect(note.type).toBe('decision');
    expect(note.files).toEqual(['src/services/worker/branch-promotion.ts']);
    expect(note.title).toMatch(/^Review ruling on .*branch-promotion\.ts: Treat a failed branch listing.* \(PR #182\)$/);
    expect(note.text.startsWith('[Imported from a GitHub review thread.')).toBe(true);
    expect(note.text).toContain('What the reviewer raised:\ngithub-actions (bot), 2026-11-04:\n> ');
    expect(note.text).toContain('How it was settled:\nsmashingtags, 2026-11-05:\n> Never cache a panel');
    expect(note.text).toContain('Link: https://github.com/imogenlabs/memindex/pull/182#discussion_r2');
    expect(note.metadata).toMatchObject({ source: 'github-review', untrusted: true, project: REPO, pullRequest: 182, sourceFingerprint: `github-review:${REPO}:PRRT_answered` });
  });
  it('keeps the opening comment and the newest replies of a long discussion', () => {
    const talk = Array.from({ length: 12 }, (_, i) => ({ ...ANSWERED.comments.nodes[1], url: `u${i}`, body: `comment number ${i} in a long debate`, createdAt: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z` }));
    const note = buildReviewNote(REPO, REPO, pr, { ...ANSWERED, comments: { nodes: talk } });
    expect(note.text).toContain('comment number 0 ');
    expect(note.text).toContain('comment number 11 ');
    expect(note.text).not.toContain('comment number 2 ');
    expect(note.text).toContain('5 comments in the middle are not copied');
  });
  it('changes its version when the thread gets a new reply or is resolved', () => {
    const more = { ...ANSWERED, comments: { nodes: [...ANSWERED.comments.nodes, { ...ANSWERED.comments.nodes[1], updatedAt: '2026-11-06T00:00:00Z' }] } };
    expect(versionOf(more)).not.toBe(versionOf(ANSWERED));
    expect(versionOf({ ...ANSWERED, isResolved: true })).not.toBe(versionOf(ANSWERED));
  });
});

describe('the GitHub token', () => {
  it('comes from the environment first, then from gh, and is an error when neither has it', async () => {
    expect(await readGitHubToken({ GITHUB_TOKEN: ' env-token ' }, async () => 'gh-token')).toBe('env-token');
    expect(await readGitHubToken({ GH_TOKEN: 'other' }, async () => 'gh-token')).toBe('other');
    expect(await readGitHubToken({}, async () => 'gh-token\n')).toBe('gh-token');
    await expect(readGitHubToken({}, async () => { throw new Error('gh: not found'); })).rejects.toThrow(/gh auth login/);
  });
  it('goes only to api.github.com, as a bearer header', async () => {
    const { client, calls } = fakeGitHub(standardRepo());
    for await (const _ of client.pullRequests('imogenlabs', 'memindex')) { /* walk */ }
    expect(calls[0].url).toBe('https://api.github.com/graphql');
    expect(calls[0].headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });
  it('is hidden from errors, even one that echoes it back', async () => {
    const { client } = fakeGitHub(() => json({ errors: [{ message: `bad credentials ${TOKEN} and github_pat_${'a'.repeat(30)}` }] }));
    const error = await (async () => { for await (const _ of client.pullRequests('o', 'n')) { /* walk */ } })().catch(e => e as Error);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as Error).message).not.toContain(TOKEN);
    expect((error as Error).message).not.toContain('github_pat_');
    expect((error as Error).message).toContain('[hidden]');
  });
  it('never reaches a stored note, though the review text quotes it', async () => {
    const { client } = fakeGitHub(standardRepo([EXTRA_THREAD]));
    const { sink, notes } = memorySink();
    await importReviewRulings(client, sink, openState(), options);
    const [note] = [...notes.values()];
    expect(JSON.stringify(note)).not.toContain(TOKEN);
    expect(note.text).toContain('[hidden]');
    expect(readFileSync(join(dataDir, 'review-import-state.json'), 'utf8')).not.toContain(TOKEN);
  });
});

describe('the GitHub client', () => {
  it('pages through pull requests and stops at --since', async () => {
    const { client, calls } = fakeGitHub(({ variables }) => variables.after === null
      ? json(prsPage([PR_182([RESOLVED])], true))
      : json(prsPage([PR_181([OPEN_QUESTION])], false)));
    const all: number[] = [];
    for await (const pr of client.pullRequests('o', 'n')) all.push(pr.number);
    expect(all).toEqual([182, 181]);
    expect(calls[1].body.variables.after).toBe('CUR1');
    const recent: number[] = [];
    for await (const pr of client.pullRequests('o', 'n', { since: '2026-11-01' })) recent.push(pr.number);
    expect(recent).toEqual([182]);
  });
  it('fetches the rest of a pull request with more than a page of threads', async () => {
    const { client } = fakeGitHub(({ query }) => query.includes('... on PullRequest {')
      ? json({ data: { node: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [EXTRA_THREAD] } } } })
      : json(prsPage([PR_182([RESOLVED], true)], false)));
    const [pr] = await (async () => { const out = []; for await (const p of client.pullRequests('o', 'n')) out.push(p); return out; })();
    expect(pr.threads.map(t => t.id)).toEqual(['PRRT_resolved', 'PRRT_extra']);
  });
  it('fetches the rest of a long thread, so a late answer is not missed', async () => {
    const late = { url: 'u9', body: 'Settled: always paginate. Done in the next commit.', createdAt: '2026-11-06T00:00:00Z', updatedAt: '2026-11-06T00:00:00Z', author: { login: 'smashingtags', __typename: 'User' } };
    const long = { ...BOT_ONLY_OPEN, comments: { pageInfo: { hasNextPage: true, endCursor: 'C1' }, nodes: [...BOT_ONLY_OPEN.comments.nodes] } };
    const { client, calls } = fakeGitHub(({ query }) => query.includes('PullRequestReviewThread')
      ? json({ data: { node: { comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [late] } } } })
      : json(prsPage([PR_182([long])], false)));
    const [pr] = await (async () => { const out = []; for await (const p of client.pullRequests('o', 'n')) out.push(p); return out; })();
    expect(pr.threads[0].comments.nodes.map(c => c.url)).toEqual([BOT_ONLY_OPEN.comments.nodes[0].url, 'u9']);
    expect(calls[1].body.variables).toEqual({ id: 'PRRT_bot_only', after: 'C1' });
    expect(isRuling(pr.threads[0])).toBe(true);
  });
  it('waits and retries when GitHub says slow down, and explains a refused token', async () => {
    let tries = 0;
    const slept: number[] = [];
    const fetchImpl = (async () => (++tries < 3 ? json({}, 429, { 'retry-after': '2' }) : json(prsPage([], false)))) as unknown as typeof fetch;
    const client = new GitHubClient(TOKEN, fetchImpl, { sleep: async ms => { slept.push(ms); } });
    for await (const _ of client.pullRequests('o', 'n')) { /* walk */ }
    expect(slept).toEqual([2000, 2000]);
    const refused = fakeGitHub(() => json({}, 401));
    await expect((async () => { for await (const _ of refused.client.pullRequests('o', 'n')) { /* walk */ } })()).rejects.toThrow(/refused the token/);
  });
  it('says so when the repository cannot be seen', async () => {
    const { client } = fakeGitHub(() => json({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository' }] }));
    await expect((async () => { for await (const _ of client.pullRequests('o', 'n')) { /* walk */ } })()).rejects.toThrow(/cannot find that repository/);
  });
  it('accepts owner/name and nothing else', () => {
    expect(parseRepo('imogenlabs/memindex')).toEqual({ owner: 'imogenlabs', name: 'memindex' });
    for (const bad of ['memindex', 'a/b/c', 'https://github.com/a/b', '../x', 'a/..', '']) expect(() => parseRepo(bad)).toThrow(GitHubError);
  });
});

describe('the import', () => {
  it('writes one decision note per ruling, and a second run writes nothing', async () => {
    const { client } = fakeGitHub(standardRepo());
    const { sink, notes } = memorySink();
    const first = await importReviewRulings(client, sink, openState(), options);
    expect(first).toMatchObject({ found: 2, created: 2, updated: 0, unchanged: 0, failed: 0 });
    expect([...notes.values()].every(note => note.type === 'decision')).toBe(true);
    const again = await importReviewRulings(client, sink, openState(), options);
    expect(again).toMatchObject({ found: 2, created: 0, updated: 0, unchanged: 2 });
    expect(sink.write).toHaveBeenCalledTimes(2);
  });
  it('picks up only the thread that changed, and a new one', async () => {
    const { sink } = memorySink();
    await importReviewRulings(fakeGitHub(standardRepo()).client, sink, openState(), options);
    const replied = { ...ANSWERED, comments: { nodes: [...ANSWERED.comments.nodes, { ...ANSWERED.comments.nodes[1], body: 'One more thing: log it too.', updatedAt: '2026-11-07T00:00:00Z' }] } };
    const next = await importReviewRulings(fakeGitHub(standardRepo([BOT_ONLY_OPEN, replied, RESOLVED, EXTRA_THREAD])).client, sink, openState(), options);
    expect(next).toMatchObject({ found: 3, created: 1, updated: 1, unchanged: 1 });
  });
  it('a dry run counts, shows a sample and writes nothing, not even its state', async () => {
    const { client } = fakeGitHub(standardRepo());
    const result = await importReviewRulings(client, null, openState(), { ...options, dryRun: true });
    expect(result).toMatchObject({ found: 2, wouldWrite: 2, created: 2, dryRun: true });
    expect(result.sample?.type).toBe('decision');
    expect(() => readFileSync(join(dataDir, 'review-import-state.json'))).toThrow();
  });
  it('stops at --limit, newest pull requests first', async () => {
    const { sink, notes } = memorySink();
    const result = await importReviewRulings(fakeGitHub(standardRepo()).client, sink, openState(), { ...options, limit: 1 });
    expect(result.found).toBe(1);
    expect([...notes.values()][0].metadata.sourceFingerprint).toContain('PRRT_answered');
  });
  it('writes a note again when the destination lost it', async () => {
    const { sink } = memorySink();
    const checked: string[] = [];
    const verifying: NoteSink = { ...sink, verify: mock(async (recorded: Array<{ titlePrefix: string }>) => { checked.push(...recorded.map(r => r.titlePrefix)); return new Set(['PRRT_resolved']); }) };
    await importReviewRulings(fakeGitHub(standardRepo()).client, verifying, openState(), options);
    const again = await importReviewRulings(fakeGitHub(standardRepo()).client, verifying, openState(), options);
    expect(again).toMatchObject({ updated: 1, unchanged: 1 });
    expect(checked.every(prefix => prefix === 'Review ruling on ')).toBe(true);
  });
  it('asks before a very large run and stops when declined', async () => {
    const many = Array.from({ length: 205 }, (_, i) => ({ ...RESOLVED, id: `PRRT_${i}` }));
    const { sink } = memorySink();
    const confirm = mock(async () => false);
    await expect(importReviewRulings(fakeGitHub(standardRepo(many)).client, sink, openState(), { ...options, confirm })).rejects.toBeInstanceOf(ImportDeclinedError);
    expect(sink.write).not.toHaveBeenCalled();
  });
});

describe('the worker sink', () => {
  it('sends the kind and the file along with the note', async () => {
    let sent: any;
    const sink = workerSink(async (_path, init) => { sent = JSON.parse(String(init.body)); return json({ id: 7, success: true }); });
    await sink.write(buildReviewNote(REPO, REPO, { id: 'p', number: 1, title: 't', url: 'u', updatedAt: '2026-11-05T00:00:00Z', threads: [] }, RESOLVED));
    expect(sent).toMatchObject({ type: 'decision', files: ['src/servers/mcp-server.ts'], upsert: true, project: REPO });
  });
});

describe('the hosted sink', () => {
  it('sends the kind and the file to the server when it stores or edits a ruling', async () => {
    const added: any[] = [];
    const patched: any[] = [];
    const api = {
      addObservation: mock(async (input: any) => { added.push(input); return { memory: { id: 'm1' } } as any; }),
      updateObservation: mock(async (_id: string, fields: any) => { patched.push(fields); }),
      deleteObservation: mock(async () => {}),
    };
    const sink = serverSink(api as any, 'proj');
    const note = buildReviewNote(REPO, REPO, { id: 'p', number: 1, title: 't', url: 'u', updatedAt: '2026-11-05T00:00:00Z', threads: [] }, RESOLVED);
    await sink.write(note);
    expect(added[0].fields).toMatchObject({ type: 'decision', filesModified: ['src/servers/mcp-server.ts'] });
    await sink.write(note, { id: 'm1', updated: 'x' });
    expect(patched[0]).toMatchObject({ type: 'decision', filesModified: ['src/servers/mcp-server.ts'] });
  });
});

describe('checking earlier notes', () => {
  it('knows one ruling from another by its source, not only by its title', async () => {
    const meta = (thread: string) => JSON.stringify({ sourceFingerprint: `github-review:${REPO}:${thread}` });
    const sink = workerSink(async () => json([
      { id: 1, project: 'p', title: 'Review ruling on a.ts: x (PR #1)', metadata: meta('PRRT_one') },
      { id: 2, project: 'p', title: 'Review ruling on b.ts: y (PR #2)', metadata: meta('PRRT_other') },
    ]));
    const bad = await sink.verify!([
      { key: 'PRRT_one', id: '1', area: 'p', titlePrefix: 'Review ruling on ', fingerprint: `github-review:${REPO}:PRRT_one` },
      { key: 'PRRT_two', id: '2', area: 'p', titlePrefix: 'Review ruling on ', fingerprint: `github-review:${REPO}:PRRT_two` },
    ]);
    expect([...bad]).toEqual(['PRRT_two']);
  });
});

describe('the command', () => {
  it('needs a repository and a sane limit and date', () => {
    expect(() => parseReviewArgs([])).toThrow(/Say which GitHub repository/);
    expect(() => parseReviewArgs(['--repo', 'nonsense'])).toThrow(/owner\/name/);
    expect(() => parseReviewArgs(['--repo', REPO, '--limit', '0'])).toThrow(/whole number/);
    expect(() => parseReviewArgs(['--repo', REPO, '--since', 'yesterday'])).toThrow(/2026-01-31/);
    expect(parseReviewArgs(['--repo', REPO, '--limit', '5', '--since', '2026-01-31', '--project', 'x', '--dry-run', '--yes']))
      .toEqual({ repo: REPO, limit: 5, since: '2026-01-31', project: 'x', dryRun: true, yes: true });
  });
  it('files rulings under owner/name when run outside a checkout of that repo', async () => {
    expect(await defaultProject(REPO, tmpdir())).toBe(REPO);
  });
  it('reports what a dry run would do and what a real run did, in plain words', () => {
    const base = { found: 2, created: 2, updated: 0, unchanged: 0, pending: 0, failed: 0, wouldWrite: 2, sample: null, failures: [], pendingExamples: [] };
    const dry = formatReviewReport({ ...base, dryRun: true }, REPO, 'this machine', 'Notes are stored as written.');
    expect(dry[0]).toBe('Dry run. Nothing was written.');
    expect(dry.join('\n')).toContain('A real run would write 2 notes (project imogenlabs/memindex).');
    const real = formatReviewReport({ ...base, dryRun: false }, REPO, 'this machine');
    expect(real[0]).toBe('Found 2 review rulings. Saved to this machine: 2 new, 0 updated, 0 unchanged.');
    expect(formatReviewReport({ ...base, found: 0, created: 0, wouldWrite: 0, dryRun: false }, REPO, 'x').join('\n')).toContain('No settled review threads');
  });
});
