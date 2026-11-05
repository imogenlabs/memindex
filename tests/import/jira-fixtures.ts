// Shapes recorded from Jira Cloud REST API v3 (/search/jql and /issue/{key}/comment), trimmed to what the import reads.
export const SITE = 'https://example-team.atlassian.net';
export const EMAIL = 'dev@example.com';
export const TOKEN = 'ATATT3xFfGF0-secret-token-value-1234';

const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (value: string) => ({ type: 'text', text: value });

export const ADF_DESCRIPTION = {
  type: 'doc',
  version: 1,
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [text('Why')] },
    para(text('Searches stall when the index is rebuilt. '), { type: 'mention', attrs: { id: 'u1', text: '@Ada Lovelace' } }, text(' saw it first.')),
    { type: 'bulletList', content: [
      { type: 'listItem', content: [para(text('rebuild takes 40s'))] },
      { type: 'listItem', content: [para(text('see '), { type: 'inlineCard', attrs: { url: 'https://example-team.atlassian.net/browse/DEMO-7' } })] },
    ] },
    { type: 'orderedList', attrs: { order: 1 }, content: [
      { type: 'listItem', content: [para(text('stop the worker'))] },
      { type: 'listItem', content: [para(text('run the rebuild'))] },
    ] },
    { type: 'codeBlock', attrs: { language: 'sh' }, content: [text('npx memindex restart')] },
    { type: 'table', content: [
      { type: 'tableRow', content: [
        { type: 'tableHeader', content: [para(text('Step'))] },
        { type: 'tableHeader', content: [para(text('Owner'))] },
      ] },
      { type: 'tableRow', content: [
        { type: 'tableCell', content: [para(text('deploy'))] },
        { type: 'tableCell', content: [para(text('Grace'))] },
      ] },
    ] },
    { type: 'panel', attrs: { panelType: 'info' }, content: [para(text('Decision: keep SQLite'), { type: 'hardBreak' }, text('until 2027 '), { type: 'emoji', attrs: { shortName: ':+1:', text: '👍' } })] },
    { type: 'taskList', attrs: { localId: 't' }, content: [
      { type: 'taskItem', attrs: { localId: '1', state: 'DONE' }, content: [text('write it up')] },
      { type: 'taskItem', attrs: { localId: '2', state: 'TODO' }, content: [text('ship it')] },
    ] },
  ],
};

export const ADF_TEXT = [
  'Why',
  'Searches stall when the index is rebuilt. @Ada Lovelace saw it first.',
  '- rebuild takes 40s',
  '- see https://example-team.atlassian.net/browse/DEMO-7',
  '1. stop the worker',
  '2. run the rebuild',
  'npx memindex restart',
  'Step | Owner',
  'deploy | Grace',
  'Decision: keep SQLite\nuntil 2027 👍',
  '[x] write it up',
  '[ ] ship it',
].join('\n');

const comment = (author: string, created: string, body: string) => ({
  author: { displayName: author },
  created,
  body: { type: 'doc', version: 1, content: [para(text(body))] },
});

export function issue(n: number, updated: string, extra: Record<string, unknown> = {}) {
  return {
    id: String(10000 + n),
    key: `DEMO-${n}`,
    fields: {
      summary: `Ticket number ${n}`,
      status: { name: 'In Progress' },
      resolution: null,
      issuetype: { name: 'Story' },
      priority: { name: 'High' },
      assignee: { displayName: 'Grace Hopper' },
      labels: ['search', 'index'],
      description: n === 1 ? ADF_DESCRIPTION : { type: 'doc', version: 1, content: [para(text(`Body of ${n}`))] },
      updated,
      comment: { comments: [], total: 0, maxResults: 50, startAt: 0 },
      ...extra,
    },
  };
}

export const SIX_COMMENTS = [1, 2, 3, 4, 5, 6].map(i => comment(`Person ${i}`, `2026-10-0${i}T09:00:00.000+0000`, `comment ${i}`));
export const FIRST_PAGE = { issues: [issue(1, '2026-11-01T10:00:00.000+0000'), issue(2, '2026-10-31T10:00:00.000+0000')], nextPageToken: 'page-two' };
export const SECOND_PAGE = { issues: [issue(3, '2026-10-30T10:00:00.000+0000')], isLast: true };
