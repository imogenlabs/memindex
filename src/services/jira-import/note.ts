import { adfToText } from './adf.js';
import type { JiraComment, JiraIssue } from './jira-client.js';

export const COMMENTS_KEPT = 5;

export interface JiraNote {
  title: string;
  text: string;
  metadata: Record<string, unknown>;
}

export function areaFor(projectKey: string): string {
  return `jira-${projectKey.trim().toLowerCase()}`;
}

function commentLine(comment: JiraComment): string {
  const who = comment.author?.displayName || 'Someone';
  const when = comment.created ? comment.created.slice(0, 10) : 'undated';
  const body = adfToText(comment.body).replace(/\n/g, '\n  ');
  return `- ${who} (${when}): ${body || '(empty)'}`;
}

export function buildNote(issue: JiraIssue, site: string, comments: JiraComment[]): JiraNote {
  const f = issue.fields;
  const projectKey = issue.key.split('-')[0] ?? issue.key;
  const host = new URL(site).host;
  const title = `${issue.key}: ${f.summary?.trim() || '(no summary)'}`;
  const facts: Array<[string, string]> = [
    ['Status', f.status?.name ?? 'unknown'],
    ['Resolution', f.resolution?.name ?? 'none'],
    ['Type', f.issuetype?.name ?? 'unknown'],
    ['Priority', f.priority?.name ?? 'none'],
    ['Assignee', f.assignee?.displayName ?? 'unassigned'],
    ['Labels', f.labels?.length ? f.labels.join(', ') : 'none'],
    ['Updated', f.updated ?? 'unknown'],
    ['Link', `${site}/browse/${issue.key}`],
  ];
  const description = adfToText(f.description);
  const sections = [
    title,
    facts.map(([name, value]) => `${name}: ${value}`).join('\n'),
    `Description:\n${description || '(none)'}`,
  ];
  if (comments.length > 0) {
    sections.push(`Newest comments (newest first):\n${comments.map(commentLine).join('\n')}`);
  }
  return {
    title,
    text: sections.join('\n\n'),
    metadata: {
      title,
      source: 'jira',
      project: areaFor(projectKey),
      jiraKey: issue.key,
      jiraUpdated: f.updated ?? null,
      jiraStatus: f.status?.name ?? null,
      sourceFingerprint: `jira:${host}:${issue.key}`,
    },
  };
}
