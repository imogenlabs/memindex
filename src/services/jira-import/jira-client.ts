import { redact, secretsFor } from './redact.js';

export interface JiraCredentials {
  baseUrl: string;
  email: string;
  token: string;
}

export interface JiraComment {
  author?: { displayName?: string } | null;
  created?: string;
  body?: unknown;
}

export interface JiraIssue {
  id: string;
  key: string;
  fields: {
    summary?: string;
    status?: { name?: string } | null;
    resolution?: { name?: string } | null;
    issuetype?: { name?: string } | null;
    priority?: { name?: string } | null;
    assignee?: { displayName?: string } | null;
    labels?: string[];
    description?: unknown;
    updated?: string;
    comment?: { comments?: JiraComment[]; total?: number } | null;
  };
}

export class JiraError extends Error {
  readonly status: number | null;
  retryAfterMs?: number;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'JiraError';
    this.status = status;
  }
}

export const ISSUE_FIELDS = [
  'summary', 'status', 'resolution', 'issuetype', 'priority', 'assignee',
  'labels', 'description', 'updated', 'comment',
];

const PAGE_SIZE = 100;

const ATLASSIAN_HOST = /(^|\.)(atlassian\.net|jira\.com)$/i;

export function normalizeBaseUrl(raw: string, allowAnyHost = false): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) throw new JiraError('Say which Jira site to read: set JIRA_BASE_URL (for example https://yourteam.atlassian.net).');
  const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !loopback) {
    throw new JiraError('The Jira address must start with https://, so your token is not sent in the clear.');
  }
  if (!allowAnyHost && !ATLASSIAN_HOST.test(url.hostname)) {
    throw new JiraError(`${url.host} is not an Atlassian Cloud site (yourteam.atlassian.net). Your token would be sent there. If it really is your Jira, add --allow-other-host.`);
  }
  return `${url.protocol}//${url.host}`;
}

export interface JiraClientOptions {
  allowAnyHost?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_ATTEMPTS = 5;
const MAX_WAIT_MS = 10 * 60_000;

/** Retry-After is either a number of seconds or an HTTP date. Milliseconds to wait, or undefined. */
export function parseRetryAfter(header: string | null, now = Date.now()): number | undefined {
  if (header === null || header.trim() === '') return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : undefined;
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export class JiraClient {
  private readonly baseUrl: string;
  private readonly authorization: string;
  private readonly secrets: string[];

  private readonly sleep: (ms: number) => Promise<void>;

  constructor(credentials: JiraCredentials, private readonly fetchImpl: typeof fetch = fetch, options: JiraClientOptions = {}) {
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.baseUrl = normalizeBaseUrl(credentials.baseUrl, options.allowAnyHost);
    this.authorization = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
    this.secrets = secretsFor(credentials.email, credentials.token);
  }

  get site(): string {
    return this.baseUrl;
  }

  /** Strips the credentials out of anything that is about to be shown or logged. */
  clean(message: string): string {
    return redact(message, this.secrets);
  }

  /** Jira says "slow down" with 429 (and sometimes 503); wait as long as it asks, then try again. */
  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.callOnce(method, path, body);
      } catch (error) {
        const busy = error instanceof JiraError && (error.status === 429 || error.status === 503);
        if (!busy || attempt >= MAX_ATTEMPTS) throw error;
        const asked = (error as JiraError).retryAfterMs;
        const wait = asked ?? 1000 * 2 ** (attempt - 1);
        // Retrying before Jira's cooldown ends only extends it; stop and say so instead.
        if (wait > MAX_WAIT_MS) throw new JiraError(`Jira asked us to wait ${Math.round(wait / 60000)} minutes (429). Run the import again later; it skips what already arrived.`, 429);
        await this.sleep(wait);
      }
    }
  }

  private async callOnce(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        redirect: 'error',
        headers: {
          Authorization: this.authorization,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new JiraError(this.clean(`Could not reach ${this.baseUrl}: ${reason}`));
    }
    const raw = await response.text().catch(() => '');
    if (!response.ok) {
      const failure = new JiraError(this.clean(this.explain(response.status, raw)), response.status);
      failure.retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
      throw failure;
    }
    try {
      return JSON.parse(raw);
    } catch {
      throw new JiraError(this.clean(`${this.baseUrl} did not answer with JSON. Check that the address is a Jira Cloud site.`), response.status);
    }
  }

  private explain(status: number, raw: string): string {
    if (status === 401) return 'Jira refused the email and API token (401). Check JIRA_EMAIL and JIRA_API_TOKEN: https://memindex.ai/docs/import-jira#connect-your-jira-first';
    if (status === 403) return 'Jira says this account may not read that (403). Check its project permissions.';
    if (status === 429) return 'Jira asked us to slow down (429). Run the import again in a minute; it skips what already arrived.';
    let detail = '';
    try {
      const parsed = JSON.parse(raw) as { errorMessages?: string[]; errors?: Record<string, string> };
      detail = [...(parsed.errorMessages ?? []), ...Object.values(parsed.errors ?? {})].join('; ');
    } catch {
      // A body that is not JSON adds nothing worth showing.
    }
    return `Jira answered ${status}${detail ? `: ${detail}` : '.'}`;
  }

  /**
   * Jira answers a search with a wrong token as if nobody were logged in: 200 and no tickets.
   * Asking who we are first turns that into a clear 401.
   */
  async checkLogin(): Promise<void> {
    await this.call('GET', '/rest/api/3/myself');
  }

  /** Pages through /rest/api/3/search/jql with nextPageToken until the list ends or `limit` is reached. */
  async search(jql: string, limit?: number): Promise<JiraIssue[]> {
    const issues: JiraIssue[] = [];
    let nextPageToken: string | undefined;
    for (;;) {
      const want = limit === undefined ? PAGE_SIZE : Math.min(PAGE_SIZE, limit - issues.length);
      const page = await this.call('POST', '/rest/api/3/search/jql', {
        jql,
        fields: ISSUE_FIELDS,
        maxResults: want,
        ...(nextPageToken ? { nextPageToken } : {}),
      });
      issues.push(...((page.issues ?? []) as JiraIssue[]));
      nextPageToken = typeof page.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : undefined;
      if (!nextPageToken || page.isLast === true || (limit !== undefined && issues.length >= limit)) break;
    }
    return limit === undefined ? issues : issues.slice(0, limit);
  }

  /** The newest comments first. The search reply carries only the oldest page of a long thread. */
  async newestComments(issue: JiraIssue, count: number): Promise<JiraComment[]> {
    const inline = issue.fields.comment?.comments ?? [];
    const total = issue.fields.comment?.total ?? inline.length;
    if (total > inline.length) {
      const page = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(issue.key)}/comment?orderBy=-created&maxResults=${count}`);
      return ((page.comments ?? []) as JiraComment[]).slice(0, count);
    }
    return [...inline].sort((a, b) => String(b.created ?? '').localeCompare(String(a.created ?? ''))).slice(0, count);
  }
}
