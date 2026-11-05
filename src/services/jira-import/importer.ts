import type { JiraClient, JiraIssue } from './jira-client.js';
import { COMMENTS_KEPT, buildNote, type JiraNote } from './note.js';
import type { JiraImportState } from './state.js';

/** Where notes go: the local worker or a MemIndex server. */
export interface NoteSink {
  save(note: JiraNote): Promise<{ id: string; duplicate: boolean }>;
  /** True when a note was deleted; false when there was nothing this machine could delete. */
  remove(id: string): Promise<boolean>;
}

export interface JiraImportOptions {
  projectKey: string;
  limit?: number;
  since?: string;
  jql?: string;
  dryRun: boolean;
}

export interface JiraImportResult {
  found: number;
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
  dryRun: boolean;
  /** Dry run: how many notes a real run would write (new plus changed). */
  wouldWrite: number;
  sample: JiraNote | null;
  failures: Array<{ key: string; reason: string }>;
}

export function buildJql(options: Pick<JiraImportOptions, 'projectKey' | 'since' | 'jql'>): string {
  if (options.jql) return options.jql;
  const clauses = [`project = "${options.projectKey.replace(/"/g, '')}"`];
  if (options.since) clauses.push(`updated >= "${options.since}"`);
  return `${clauses.join(' AND ')} ORDER BY updated DESC`;
}

export function validateSince(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new Error('--since needs a date like 2026-01-31.');
  }
  return value;
}

const FAILURE_EXAMPLES = 5;

export async function importJiraTickets(
  jira: JiraClient,
  sink: NoteSink | null,
  state: JiraImportState,
  options: JiraImportOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<JiraImportResult> {
  await jira.checkLogin();
  const issues = await jira.search(buildJql(options), options.limit);
  const result: JiraImportResult = {
    found: issues.length, created: 0, updated: 0, unchanged: 0, failed: 0,
    dryRun: options.dryRun, wouldWrite: 0, sample: null, failures: [],
  };
  const fail = (key: string, error: unknown): void => {
    result.failed++;
    if (result.failures.length < FAILURE_EXAMPLES) {
      result.failures.push({ key, reason: jira.clean(error instanceof Error ? error.message : String(error)) });
    }
  };

  let done = 0;
  for (const issue of issues) {
    const known = state.get(issue.key);
    const current = issue.fields.updated ?? '';
    if (known && known.updated === current) {
      result.unchanged++;
    } else {
      try {
        const comments = await jira.newestComments(issue, COMMENTS_KEPT);
        const note = scrub(buildNote(issue, jira.site, comments), jira);
        if (options.dryRun || !sink) {
          result.wouldWrite++;
          if (known) result.updated++; else result.created++;
          result.sample ??= note;
        } else {
          await writeTicket(sink, state, issue, note, known?.id);
          if (known) result.updated++; else result.created++;
        }
      } catch (error) {
        if (error instanceof SinkRefusedError) throw error;
        fail(issue.key, error);
      }
    }
    onProgress?.(++done, issues.length);
  }
  return result;
}

/** A ticket can quote anything, including a pasted token; none of it may reach a note or a sample. */
function scrub(note: JiraNote, jira: JiraClient): JiraNote {
  const metadata: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(note.metadata)) {
    metadata[name] = typeof value === 'string' ? jira.clean(value) : value;
  }
  return { title: jira.clean(note.title), text: jira.clean(note.text), metadata };
}

/** The sink turned our key away; every further note would fail the same way. */
export class SinkRefusedError extends Error {}

async function writeTicket(sink: NoteSink, state: JiraImportState, issue: JiraIssue, note: JiraNote, previousId?: string): Promise<void> {
  if (previousId) {
    await sink.remove(previousId);
    // Forgotten now, so if the save below fails the next run writes the ticket again.
    state.forget(issue.key);
  }
  try {
    let saved = await sink.save(note);
    if (saved.duplicate) {
      // A note for this ticket already exists but this machine had no record of it
      // (the state file was lost). Replace it so the text is current and nothing doubles.
      const removed = await sink.remove(saved.id);
      saved = await sink.save(note);
      // A note this machine cannot delete (synced from another device) stays as the ticket's note.
      if (saved.duplicate && removed) throw new Error('an older note for this ticket is still there after asking to remove it');
    }
    state.set(issue.key, { id: saved.id, updated: issue.fields.updated ?? '' });
  } catch (error) {
    if (error instanceof SinkRefusedError || !previousId) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${reason} (the earlier note was already removed; run the import again to write it)`);
  }
}
