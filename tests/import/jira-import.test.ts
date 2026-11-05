import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { adfToText } from '../../src/services/jira-import/adf.js';
import { buildJql, importJiraTickets, SinkRefusedError, validateSince, type NoteSink } from '../../src/services/jira-import/importer.js';
import { JiraClient, JiraError } from '../../src/services/jira-import/jira-client.js';
import { areaFor, buildNote, type JiraNote } from '../../src/services/jira-import/note.js';
import { redact, secretsFor } from '../../src/services/jira-import/redact.js';
import { serverSink, workerSink } from '../../src/services/jira-import/sinks.js';
import { JiraImportState, STATE_FILE_NAME } from '../../src/services/jira-import/state.js';
import { parseJiraArgs, readJiraCredentials, formatJiraReport } from '../../src/npx-cli/commands/jira-import.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { ServerClientError } from '../../src/services/hooks/server-client.js';
import { ADF_DESCRIPTION, ADF_TEXT, EMAIL, FIRST_PAGE, SECOND_PAGE, SIX_COMMENTS, SITE, TOKEN, issue } from './jira-fixtures.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function fakeJira(handler: (url: string, body: any) => Response | Promise<Response>) {
  const calls: Array<{ url: string; body: any; headers: Headers }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body, headers: new Headers(init.headers) });
    return handler(url, body);
  }) as unknown as typeof fetch;
  return { client: new JiraClient({ baseUrl: SITE, email: EMAIL, token: TOKEN }, fetchImpl), calls };
}

function memorySink() {
  const notes = new Map<string, JiraNote>();
  let next = 1;
  const sink: NoteSink = {
    save: mock(async (note: JiraNote) => {
      const same = [...notes].find(([, n]) => n.metadata.sourceFingerprint === note.metadata.sourceFingerprint);
      if (same) return { id: same[0], duplicate: true };
      const id = String(next++);
      notes.set(id, note);
      return { id, duplicate: false };
    }),
    remove: mock(async (id: string) => notes.delete(id)),
  };
  return { sink, notes };
}

let dataDir: string;
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'memindex-jira-')); });
afterEach(() => { rmSync(dataDir, { recursive: true, force: true }); });

describe('adfToText', () => {
  it('turns a recorded Jira document into plain text', () => {
    expect(adfToText(ADF_DESCRIPTION)).toBe(ADF_TEXT);
  });
  it('passes strings through and survives empty values', () => {
    expect(adfToText('  plain old text ')).toBe('plain old text');
    expect(adfToText(null)).toBe('');
    expect(adfToText({ type: 'doc', content: [] })).toBe('');
  });
});

describe('JiraClient paging', () => {
  it('follows nextPageToken until the last page and asks for the fields it needs', async () => {
    const { client, calls } = fakeJira((_url, body) => json(body.nextPageToken === 'page-two' ? SECOND_PAGE : FIRST_PAGE));
    const issues = await client.search('project = "DEMO"');
    expect(issues.map(i => i.key)).toEqual(['DEMO-1', 'DEMO-2', 'DEMO-3']);
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(`${SITE}/rest/api/3/search/jql`);
    expect(calls[0].body.nextPageToken).toBeUndefined();
    expect(calls[1].body.nextPageToken).toBe('page-two');
    expect(calls[0].body.fields).toEqual(expect.arrayContaining(['summary', 'status', 'resolution', 'issuetype', 'priority', 'assignee', 'labels', 'description', 'updated', 'comment']));
    expect(calls[0].headers.get('authorization')).toBe(`Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')}`);
  });

  it('stops at --limit without asking for more than it needs', async () => {
    const { client, calls } = fakeJira(() => json(FIRST_PAGE));
    const issues = await client.search('project = "DEMO"', 1);
    expect(issues).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.maxResults).toBe(1);
  });

  it('takes the newest five comments, fetching them when the search carried only part of the thread', async () => {
    const full = issue(4, '2026-11-01T10:00:00.000+0000', { comment: { comments: SIX_COMMENTS, total: 6 } });
    const { client } = fakeJira(() => json({}));
    const newest = await client.newestComments(full, 5);
    expect(newest.map(c => c.author?.displayName)).toEqual(['Person 6', 'Person 5', 'Person 4', 'Person 3', 'Person 2']);

    const partial = issue(5, '2026-11-01T10:00:00.000+0000', { comment: { comments: SIX_COMMENTS.slice(0, 2), total: 60 } });
    const { client: other, calls } = fakeJira(() => json({ comments: [...SIX_COMMENTS].reverse() }));
    const fetched = await other.newestComments(partial, 5);
    expect(calls[0].url).toContain('/rest/api/3/issue/DEMO-5/comment?orderBy=-created&maxResults=5');
    expect(fetched).toHaveLength(5);
  });

  it('refuses to send credentials over plain http to a remote host', () => {
    expect(() => new JiraClient({ baseUrl: 'http://example-team.atlassian.net', email: EMAIL, token: TOKEN })).toThrow(/https/);
  });
});

describe('the note', () => {
  it('carries every field the ticket asks for and never the credentials', () => {
    const closed = issue(1, '2026-11-01T10:00:00.000+0000', { resolution: { name: 'Done' }, comment: { comments: SIX_COMMENTS, total: 6 } });
    const note = buildNote(closed as any, SITE, SIX_COMMENTS.slice(-5).reverse());
    for (const part of ['DEMO-1: Ticket number 1', 'Status: In Progress', 'Resolution: Done', 'Type: Story', 'Priority: High', 'Assignee: Grace Hopper', 'Labels: search, index', 'rebuild takes 40s', 'Person 6 (2026-10-06): comment 6']) {
      expect(note.text).toContain(part);
    }
    expect(note.text).not.toContain(TOKEN);
    expect(note.text).not.toContain(EMAIL);
    expect(JSON.stringify(note.metadata)).not.toContain(TOKEN);
    expect(note.metadata.project).toBe('jira-demo');
    expect(areaFor(' AMEM ')).toBe('jira-amem');
  });
});

describe('re-runs', () => {
  const tickets = (updates: Record<number, string> = {}) => [1, 2, 3].map(n => issue(n, updates[n] ?? `2026-10-0${n}T10:00:00.000+0000`));
  const run = (client: JiraClient, sink: NoteSink | null, state: JiraImportState, dryRun = false) =>
    importJiraTickets(client, sink, state, { projectKey: 'DEMO', dryRun });

  it('writes new tickets once, skips unchanged ones and replaces changed ones by key', async () => {
    const { sink, notes } = memorySink();
    let current = tickets();
    const { client } = fakeJira(() => json({ issues: current, isLast: true }));

    const first = await run(client, sink, JiraImportState.open(dataDir, 'worker|x'));
    expect(first).toMatchObject({ found: 3, created: 3, updated: 0, unchanged: 0, failed: 0 });

    const second = await run(client, sink, JiraImportState.open(dataDir, 'worker|x'));
    expect(second).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
    expect(sink.save).toHaveBeenCalledTimes(3);

    current = tickets({ 2: '2026-11-02T08:00:00.000+0000' });
    const third = await run(client, sink, JiraImportState.open(dataDir, 'worker|x'));
    expect(third).toMatchObject({ created: 0, updated: 1, unchanged: 2 });
    expect(notes.size).toBe(3);
    expect([...notes.values()].filter(n => n.metadata.jiraKey === 'DEMO-2')).toHaveLength(1);
    expect([...notes.values()].find(n => n.metadata.jiraKey === 'DEMO-2')!.text).toContain('2026-11-02T08:00:00.000+0000');
  });

  it('does not double anything when the state file is lost', async () => {
    const { sink, notes } = memorySink();
    const { client } = fakeJira(() => json({ issues: tickets(), isLast: true }));
    await run(client, sink, JiraImportState.open(dataDir, 'worker|x'));
    rmSync(join(dataDir, STATE_FILE_NAME));
    const again = await run(client, sink, JiraImportState.open(dataDir, 'worker|x'));
    expect(again.failed).toBe(0);
    expect(notes.size).toBe(3);
  });

  it('keeps a note it cannot delete (synced from another device) instead of failing every run', async () => {
    const { client } = fakeJira(() => json({ issues: tickets(), isLast: true }));
    const sink: NoteSink = { save: mock(async () => ({ id: '77', duplicate: true })), remove: mock(async () => false) };
    const result = await run(client, sink, JiraImportState.open(dataDir, 'worker|x'));
    expect(result).toMatchObject({ created: 3, failed: 0 });
    expect(JiraImportState.open(dataDir, 'worker|x').get('DEMO-1')?.id).toBe('77');
  });

  it('keeps separate records for separate destinations', async () => {
    const a = memorySink();
    const b = memorySink();
    const { client } = fakeJira(() => json({ issues: tickets(), isLast: true }));
    await run(client, a.sink, JiraImportState.open(dataDir, 'worker|x'));
    const other = await run(client, b.sink, JiraImportState.open(dataDir, 'server:https://h|p|x'));
    expect(other.created).toBe(3);
  });

  it('a dry run counts and samples but writes nothing, not even the state file', async () => {
    const { client } = fakeJira(() => json({ issues: tickets(), isLast: true }));
    const result = await run(client, null, JiraImportState.open(dataDir, 'worker|x'), true);
    expect(result).toMatchObject({ dryRun: true, found: 3, created: 3, wouldWrite: 3 });
    expect(result.sample?.title).toBe('DEMO-1: Ticket number 1');
    expect(existsSync(join(dataDir, STATE_FILE_NAME))).toBe(false);
    const report = formatJiraReport(result, 'jira-demo', 'this machine').join('\n');
    expect(report).toContain('Dry run. Nothing was written.');
    expect(report).toContain('would write 3 notes');
    expect(report).toContain('Sample note:');
  });

  it('reports a ticket that fails and carries on with the rest', async () => {
    const { client } = fakeJira(() => json({ issues: tickets(), isLast: true }));
    const { sink } = memorySink();
    (sink.save as any).mockImplementationOnce(async () => { throw new Error(`boom ${TOKEN}`); });
    const result = await run(client, sink, JiraImportState.open(dataDir, 'worker|x'));
    expect(result).toMatchObject({ created: 2, failed: 1 });
    expect(JSON.stringify(result.failures)).not.toContain(TOKEN);
  });

  it('never lets a token quoted inside a ticket reach a note or the dry-run sample', async () => {
    const leaky = issue(9, '2026-11-01T10:00:00.000+0000', {
      summary: `login fails with ${TOKEN}`,
      description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: `I pasted ${TOKEN} by mistake` }] }] },
    });
    const { client } = fakeJira(() => json({ issues: [leaky], isLast: true }));
    const { sink, notes } = memorySink();
    await run(client, sink, JiraImportState.open(dataDir, 'worker|x'));
    const saved = [...notes.values()][0];
    expect(JSON.stringify(saved)).not.toContain(TOKEN);
    const dry = await run(client, null, JiraImportState.open(dataDir, 'worker|y'), true);
    expect(JSON.stringify(dry.sample)).not.toContain(TOKEN);
  });

  it('stops at once when the destination refuses the key', async () => {
    const { client } = fakeJira(() => json({ issues: tickets(), isLast: true }));
    const { sink } = memorySink();
    (sink.save as any).mockImplementation(async () => { throw new SinkRefusedError('no'); });
    await expect(run(client, sink, JiraImportState.open(dataDir, 'worker|x'))).rejects.toBeInstanceOf(SinkRefusedError);
    expect(sink.save).toHaveBeenCalledTimes(1);
  });

  it('saves the state file owner-only', async () => {
    const { client } = fakeJira(() => json({ issues: tickets(), isLast: true }));
    await run(client, memorySink().sink, JiraImportState.open(dataDir, 'worker|x'));
    const file = join(dataDir, STATE_FILE_NAME);
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
  });
});

describe('the token stays secret', () => {
  const pair = Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64');

  it('redact removes the token, the encoded pair and any Basic header', () => {
    const dirty = `failed with ${TOKEN} and ${pair} and Authorization: Basic ${pair} and ${encodeURIComponent(TOKEN)}`;
    const clean = redact(dirty, secretsFor(EMAIL, TOKEN));
    expect(clean).not.toContain(TOKEN);
    expect(clean).not.toContain(pair);
    expect(clean).not.toContain(encodeURIComponent(TOKEN));
  });

  it('a Jira error that echoes the credentials never shows them', async () => {
    const echo = fakeJira(() => json({ errorMessages: [`bad header Basic ${pair} for token ${TOKEN}`] }, 400));
    const error = await echo.client.search('x').catch(e => e as JiraError);
    expect(error).toBeInstanceOf(JiraError);
    expect((error as JiraError).message).not.toContain(TOKEN);
    expect((error as JiraError).message).not.toContain(pair);

    const down = new JiraClient({ baseUrl: SITE, email: EMAIL, token: TOKEN }, (async () => { throw new Error(`connect failed for ${TOKEN}`); }) as unknown as typeof fetch);
    const failure = await down.search('x').catch(e => e as JiraError);
    expect((failure as JiraError).message).not.toContain(TOKEN);
  });

  it('checks the login before searching, because a wrong token otherwise looks like an empty project', async () => {
    const { client, calls } = fakeJira(url => (url.endsWith('/myself') ? json({}, 401) : json({ issues: [], isLast: true })));
    const { sink } = memorySink();
    const error = await importJiraTickets(client, sink, JiraImportState.open(dataDir, 'worker|x'), { projectKey: 'DEMO', dryRun: false }).catch(e => e as JiraError);
    expect((error as JiraError).message).toContain('401');
    expect(calls.map(c => c.url)).toEqual([`${SITE}/rest/api/3/myself`]);
  });

  it('explains a refused login without the token', async () => {
    const { client } = fakeJira(() => json({}, 401));
    const error = await client.search('x').catch(e => e as JiraError);
    expect((error as JiraError).message).toContain('401');
    expect((error as JiraError).status).toBe(401);
  });
});

describe('settings and arguments', () => {
  it('reads the environment first, then the MEMINDEX_JIRA_* settings', () => {
    const settings = join(dataDir, 'settings.json');
    writeFileSync(settings, JSON.stringify({ MEMINDEX_JIRA_BASE_URL: 'https://from-settings.atlassian.net', MEMINDEX_JIRA_EMAIL: 'settings@example.com', MEMINDEX_JIRA_API_TOKEN: 'settings-token-0000' }));
    const fromSettings = readJiraCredentials({} as NodeJS.ProcessEnv, settings);
    expect(fromSettings).toEqual({ baseUrl: 'https://from-settings.atlassian.net', email: 'settings@example.com', token: 'settings-token-0000' });
    const fromEnv = readJiraCredentials({ JIRA_BASE_URL: SITE, JIRA_EMAIL: EMAIL, JIRA_API_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv, settings);
    expect(fromEnv).toEqual({ baseUrl: SITE, email: EMAIL, token: TOKEN });
  });

  it('names what is missing without printing a secret', () => {
    const settings = join(dataDir, 'none.json');
    writeFileSync(settings, '{}');
    expect(() => readJiraCredentials({ JIRA_API_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv, settings)).toThrow(/JIRA_BASE_URL.*JIRA_EMAIL/s);
    try { readJiraCredentials({ JIRA_API_TOKEN: TOKEN } as unknown as NodeJS.ProcessEnv, settings); } catch (e) { expect(String(e)).not.toContain(TOKEN); }
  });

  it('defines the three settings, empty by default', () => {
    const defaults = SettingsDefaultsManager.getAllDefaults();
    for (const key of ['MEMINDEX_JIRA_BASE_URL', 'MEMINDEX_JIRA_EMAIL', 'MEMINDEX_JIRA_API_TOKEN'] as const) {
      expect(defaults[key]).toBe('');
    }
  });

  it('parses the command line', () => {
    expect(parseJiraArgs(['--project', 'AMEM', '--limit', '50', '--since', '2026-01-31', '--dry-run'])).toEqual({ project: 'AMEM', limit: 50, since: '2026-01-31', jql: undefined, dryRun: true });
    expect(() => parseJiraArgs([])).toThrow(/Usage/);
    expect(() => parseJiraArgs(['--project', 'A B'])).toThrow(/project key/);
    expect(() => parseJiraArgs(['--project', 'AMEM', '--limit', '0'])).toThrow(/--limit/);
    expect(() => parseJiraArgs(['--project', 'AMEM', '--since', 'yesterday'])).toThrow(/--since/);
    expect(() => parseJiraArgs(['--project', 'AMEM', '--bogus'])).toThrow(/Usage/);
    expect(parseJiraArgs(['--jql', 'labels = x']).project).toBe('');
  });

  it('builds the query', () => {
    expect(buildJql({ projectKey: 'AMEM' })).toBe('project = "AMEM" ORDER BY updated DESC');
    expect(buildJql({ projectKey: 'AMEM', since: '2026-01-31' })).toBe('project = "AMEM" AND updated >= "2026-01-31" ORDER BY updated DESC');
    expect(buildJql({ projectKey: 'AMEM', jql: 'labels = x' })).toBe('labels = x');
    expect(validateSince('2026-02-03')).toBe('2026-02-03');
  });
});

describe('where notes go', () => {
  it('the worker sink saves into the ticket area and removes by id', async () => {
    const seen: Array<{ path: string; init: RequestInit }> = [];
    const sink = workerSink(async (path, init) => {
      seen.push({ path, init });
      return init.method === 'DELETE' ? new Response('{}', { status: 404 }) : json({ success: true, id: 41, duplicate: true });
    });
    const note = buildNote(issue(1, '2026-11-01T10:00:00.000+0000') as any, SITE, []);
    expect(await sink.save(note)).toEqual({ id: '41', duplicate: true });
    const body = JSON.parse(String(seen[0].init.body));
    expect(seen[0].path).toBe('/api/memory/save');
    expect(body.project).toBe('jira-demo');
    expect(body.metadata.sourceFingerprint).toBe(`jira:${new URL(SITE).host}:DEMO-1`);
    expect(await sink.remove('41')).toBe(false);
    expect(seen[1].path).toBe('/api/observation/41');
  });

  it('the worker sink treats a refused write as fatal', async () => {
    const sink = workerSink(async () => new Response('{}', { status: 401 }));
    await expect(sink.save({ title: 't', text: 't', metadata: {} })).rejects.toBeInstanceOf(SinkRefusedError);
  });

  it('the server sink uses the configured project and a stable key', async () => {
    const add = mock(async (_input: any) => ({ existing: false, memory: { id: 'abc' } }));
    const del = mock(async (id: string) => { if (id === 'gone') throw new ServerClientError('http_error', 'nope', { status: 404 }); });
    const sink = serverSink({ addObservation: add, deleteObservation: del } as any, 'proj-1');
    const note = buildNote(issue(2, '2026-11-01T10:00:00.000+0000') as any, SITE, []);
    expect(await sink.save(note)).toEqual({ id: 'abc', duplicate: false });
    expect(add.mock.calls[0][0]).toMatchObject({ projectId: 'proj-1', generationKey: `jira:${new URL(SITE).host}:DEMO-2` });
    expect(String(add.mock.calls[0][0].generationKey).startsWith('generation:')).toBe(false);
    expect(await sink.remove('gone')).toBe(false);
    const refused = serverSink({ addObservation: async () => { throw new ServerClientError('http_error', 'x', { status: 403 }); }, deleteObservation: del } as any, 'p');
    await expect(refused.save(note)).rejects.toBeInstanceOf(SinkRefusedError);
  });
});
