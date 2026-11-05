import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseRetryAfter } from '../jira-import/jira-client.js';

const run = promisify(execFile);

export interface ReviewComment {
  url?: string;
  body?: string;
  createdAt?: string;
  updatedAt?: string;
  author?: { login?: string; __typename?: string } | null;
}

export interface ReviewThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path?: string | null;
  line?: number | null;
  originalLine?: number | null;
  resolvedBy?: { login?: string } | null;
  comments: { nodes: ReviewComment[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } };
}

export interface PullRequestThreads {
  id: string;
  number: number;
  title: string;
  url: string;
  updatedAt: string;
  threads: ReviewThread[];
}

export class GitHubError extends Error {
  readonly status: number | null;
  retryAfterMs?: number;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

const REPO = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;

export function parseRepo(value: string): { owner: string; name: string } {
  const match = REPO.exec(value.trim());
  if (!match || match[2] === '.' || match[2] === '..') {
    throw new GitHubError(`"${value}" is not a GitHub repository. Write it as owner/name, like imogenlabs/memindex.`);
  }
  return { owner: match[1], name: match[2] };
}

/** The token from the environment, else from the GitHub CLI (`gh auth token`). Never from a flag, so it stays out of shell history. */
export async function readGitHubToken(
  env: NodeJS.ProcessEnv = process.env,
  ghToken: () => Promise<string> = async () => (await run('gh', ['auth', 'token'], { timeout: 10_000 })).stdout,
): Promise<string> {
  for (const name of ['GITHUB_TOKEN', 'GH_TOKEN']) {
    const value = (env[name] ?? '').trim();
    if (value) return value;
  }
  const fromGh = await ghToken().then(out => out.trim(), () => '');
  if (fromGh) return fromGh;
  throw new GitHubError('Missing GitHub login. Run "gh auth login", or set GITHUB_TOKEN to a token that can read the repository.');
}

const PAGE_PRS = 25;
const PAGE_THREADS = 100;
const PAGE_COMMENTS = 30;
const MAX_ATTEMPTS = 5;
const MAX_WAIT_MS = 10 * 60_000;
const ENDPOINT = 'https://api.github.com/graphql';

const COMMENT_FIELDS = 'url body createdAt updatedAt author { login __typename }';

const THREAD_FIELDS = `pageInfo { hasNextPage endCursor }
  nodes { id isResolved isOutdated path line originalLine resolvedBy { login }
    comments(first: ${PAGE_COMMENTS}) { pageInfo { hasNextPage endCursor } nodes { ${COMMENT_FIELDS} } } }`;

const PRS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: ${PAGE_PRS}, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { id number title url updatedAt reviewThreads(first: ${PAGE_THREADS}) { ${THREAD_FIELDS} } }
    }
  }
}`;

const MORE_THREADS_QUERY = `query($id: ID!, $after: String) {
  node(id: $id) { ... on PullRequest { reviewThreads(first: ${PAGE_THREADS}, after: $after) { ${THREAD_FIELDS} } } }
}`;

const MORE_COMMENTS_QUERY = `query($id: ID!, $after: String) {
  node(id: $id) { ... on PullRequestReviewThread { comments(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${COMMENT_FIELDS} } } } }
}`;

export interface GitHubClientOptions {
  sleep?: (ms: number) => Promise<void>;
}

export class GitHubClient {
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly token: string, private readonly fetchImpl: typeof fetch = fetch, options: GitHubClientOptions = {}) {
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  }

  /** Strips the token out of anything that is about to be shown or stored. */
  clean(message: string): string {
    return message.split(this.token).join('[hidden]').replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[hidden]');
  }

  private async call(query: string, variables: Record<string, unknown>): Promise<any> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.callOnce(query, variables);
      } catch (error) {
        const busy = error instanceof GitHubError && (error.status === 429 || error.status === 502 || error.status === 503 || error.status === 504 || (error.status === 403 && error.retryAfterMs !== undefined));
        if (!busy || attempt >= MAX_ATTEMPTS) throw error;
        const wait = (error as GitHubError).retryAfterMs ?? 1000 * 2 ** (attempt - 1);
        if (wait > MAX_WAIT_MS) throw new GitHubError(`GitHub asked us to wait ${Math.round(wait / 60000)} minutes. Run the import again later; it skips what already arrived.`, 429);
        await this.sleep(wait);
      }
    }
  }

  private async callOnce(query: string, variables: Record<string, unknown>): Promise<any> {
    let response: Response;
    try {
      response = await this.fetchImpl(ENDPOINT, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'memindex-import' },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new GitHubError(this.clean(`Could not reach GitHub: ${error instanceof Error ? error.message : String(error)}`));
    }
    const raw = await response.text().catch(() => '');
    if (!response.ok) {
      const failure = new GitHubError(this.clean(explain(response.status)), response.status);
      failure.retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
      throw failure;
    }
    let body: { data?: any; errors?: Array<{ message?: string; type?: string }> };
    try {
      body = JSON.parse(raw);
    } catch {
      throw new GitHubError('GitHub did not answer with JSON.', response.status);
    }
    if (body.errors?.length) {
      const first = body.errors[0];
      if (first.type === 'NOT_FOUND') throw new GitHubError('GitHub cannot find that repository, or this login may not read it. Check the name and the token.', 404);
      throw new GitHubError(this.clean(`GitHub said: ${body.errors.map(e => e.message).join('; ')}`));
    }
    return body.data;
  }

  /** A long thread arrives 30 comments at a time; the answer is usually in the last ones. */
  private async allComments(thread: ReviewThread): Promise<void> {
    let more = thread.comments.pageInfo;
    while (more?.hasNextPage) {
      const next = await this.call(MORE_COMMENTS_QUERY, { id: thread.id, after: more.endCursor });
      const page = next?.node?.comments;
      if (!page) throw new GitHubError('GitHub did not return the rest of a review thread.');
      thread.comments.nodes.push(...page.nodes);
      more = page.pageInfo;
    }
  }

  /**
   * Pull requests newest-updated first, each with its review threads. `since` (a date) stops
   * the walk at the first pull request not touched since.
   */
  async *pullRequests(owner: string, name: string, options: { since?: string } = {}): AsyncGenerator<PullRequestThreads> {
    let after: string | null = null;
    for (;;) {
      const data = await this.call(PRS_QUERY, { owner, name, after });
      const page = data?.repository?.pullRequests;
      if (!page) throw new GitHubError('GitHub cannot find that repository, or this login may not read it.', 404);
      for (const pr of page.nodes as Array<any>) {
        if (options.since && String(pr.updatedAt).slice(0, 10) < options.since) return;
        const threads: ReviewThread[] = [...pr.reviewThreads.nodes];
        let more = pr.reviewThreads.pageInfo;
        while (more.hasNextPage) {
          const next = await this.call(MORE_THREADS_QUERY, { id: pr.id, after: more.endCursor });
          threads.push(...next.node.reviewThreads.nodes);
          more = next.node.reviewThreads.pageInfo;
        }
        for (const thread of threads) await this.allComments(thread);
        yield { id: pr.id, number: pr.number, title: pr.title, url: pr.url, updatedAt: pr.updatedAt, threads };
      }
      if (!page.pageInfo.hasNextPage) return;
      after = page.pageInfo.endCursor;
    }
  }
}

function explain(status: number): string {
  if (status === 401) return 'GitHub refused the token (401). Run "gh auth login" again, or set a new GITHUB_TOKEN.';
  if (status === 403) return 'GitHub says this token may not read that (403). It needs read access to the repository.';
  if (status === 429) return 'GitHub asked us to slow down (429). Run the import again in a minute; it skips what already arrived.';
  return `GitHub answered ${status}.`;
}
