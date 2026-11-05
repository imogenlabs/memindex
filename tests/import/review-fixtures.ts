// Shaped like real answers from api.github.com/graphql for imogenlabs/memindex (pull request review threads).
export const REPO = 'imogenlabs/memindex';
export const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';

const human = { login: 'smashingtags', __typename: 'User' };
const bot = { login: 'github-actions', __typename: 'Bot' };

export const BOT_ONLY_OPEN = {
  id: 'PRRT_bot_only', isResolved: false, isOutdated: false, path: 'src/a.ts', line: 5, originalLine: 5, resolvedBy: null,
  comments: { nodes: [{ url: 'https://github.com/imogenlabs/memindex/pull/182#discussion_r1', body: '**Suggestion:** Rename this variable for clarity. [possible issue, importance: 3]', createdAt: '2026-11-04T22:40:04Z', updatedAt: '2026-11-04T22:40:04Z', author: bot }] },
};

export const ANSWERED = {
  id: 'PRRT_answered', isResolved: false, isOutdated: true, path: 'src/services/worker/branch-promotion.ts', line: null, originalLine: 82, resolvedBy: null,
  comments: { nodes: [
    { url: 'https://github.com/imogenlabs/memindex/pull/182#discussion_r2', body: '**Suggestion:** Treat a failed branch listing as incomplete, not just an expired deadline. A git error returns `null` and the panel is cached unchecked.\n```suggestion\n  if (late() || local === null) return INCOMPLETE;\n```\n[possible issue, importance: 7]', createdAt: '2026-11-04T22:40:04Z', updatedAt: '2026-11-04T22:40:04Z', author: bot },
    { url: 'https://github.com/imogenlabs/memindex/pull/182#discussion_r3', body: 'Never cache a panel after a failed git call. Already handled in b7a59f5e.', createdAt: '2026-11-05T01:00:00Z', updatedAt: '2026-11-05T01:00:00Z', author: human },
  ] },
};

export const RESOLVED = {
  id: 'PRRT_resolved', isResolved: true, isOutdated: false, path: 'src/servers/mcp-server.ts', line: 524, originalLine: 524, resolvedBy: human,
  comments: { nodes: [
    { url: 'https://github.com/imogenlabs/memindex/pull/182#discussion_r4', body: 'We do not call the worker from the MCP server directly. Go through the shared client, because it keeps the auth header in one place.', createdAt: '2026-11-04T10:00:00Z', updatedAt: '2026-11-04T10:00:00Z', author: human },
  ] },
};

export const OPEN_QUESTION = {
  id: 'PRRT_open', isResolved: false, isOutdated: false, path: 'src/b.ts', line: 9, originalLine: 9, resolvedBy: null,
  comments: { nodes: [{ url: 'https://github.com/imogenlabs/memindex/pull/181#discussion_r5', body: 'Should this be configurable? I am not sure about the default here.', createdAt: '2026-11-03T10:00:00Z', updatedAt: '2026-11-03T10:00:00Z', author: human }] },
};

export const EXTRA_THREAD = {
  id: 'PRRT_extra', isResolved: true, isOutdated: false, path: 'docs/cli.md', line: 3, originalLine: 3, resolvedBy: human,
  comments: { nodes: [{ url: 'https://github.com/imogenlabs/memindex/pull/182#discussion_r6', body: `Write dates as YYYY-MM-DD in the docs, never "Nov 4". Pasted by mistake: ${TOKEN}`, createdAt: '2026-11-04T11:00:00Z', updatedAt: '2026-11-04T11:00:00Z', author: human }] },
};

const pageInfo = (hasNextPage: boolean, endCursor: string | null) => ({ hasNextPage, endCursor });

export function prsPage(nodes: unknown[], more: boolean, cursor = 'CUR1') {
  return { data: { repository: { pullRequests: { pageInfo: pageInfo(more, more ? cursor : null), nodes } } } };
}

export const PR_182 = (threads: unknown[], moreThreads = false) => ({
  id: 'PR_182', number: 182, title: 'EOS-style branch promotion', url: 'https://github.com/imogenlabs/memindex/pull/182', updatedAt: '2026-11-05T01:00:00Z',
  reviewThreads: { pageInfo: pageInfo(moreThreads, moreThreads ? 'T1' : null), nodes: threads },
});

export const PR_181 = (threads: unknown[]) => ({
  id: 'PR_181', number: 181, title: 'Older change', url: 'https://github.com/imogenlabs/memindex/pull/181', updatedAt: '2026-10-01T10:00:00Z',
  reviewThreads: { pageInfo: pageInfo(false, null), nodes: threads },
});
