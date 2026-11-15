import type { JiraClient } from './jira-client.js';
import { COMMENTS_KEPT, areaFor, buildNote, type JiraNote } from './note.js';
import { IMPORT_NOTE_FORMAT, type ImportedTicket, type JiraImportState } from './state.js';

export interface WriteOutcome {
  id: string;
  /** `pending`: the old note could not be rewritten (for example it came from another device), so the ticket is not marked current. */
  status: 'created' | 'updated' | 'pending';
  reason?: string;
  /** Older notes that are replaced but could not be deleted yet. */
  superseded?: string[];
}

/** Where notes go: the local worker or a MemIndex server. Nothing is ever deleted before its replacement is stored. */
export interface NoteSink {
  write(note: JiraNote, previous?: ImportedTicket): Promise<WriteOutcome>;
  /** Of these recorded notes, the ticket keys whose note is gone or is not that ticket's note any more. */
  verify?(recorded: Array<{ key: string; id: string; area: string; titlePrefix: string; fingerprint?: string }>): Promise<Set<string>>;
  /** Deletes a superseded note. True when it is gone. */
  retire?(id: string): Promise<boolean>;
}

export interface JiraImportOptions {
  projectKey: string;
  limit?: number;
  since?: string;
  jql?: string;
  dryRun: boolean;
  /** Called before a run with no --limit writes more than CONFIRM_ABOVE notes. */
  confirm?: (willWrite: number) => Promise<boolean>;
}

export interface JiraImportResult {
  found: number;
  created: number;
  updated: number;
  unchanged: number;
  pending: number;
  failed: number;
  dryRun: boolean;
  /** Dry run: how many notes a real run would write (new plus changed). */
  wouldWrite: number;
  sample: JiraNote | null;
  failures: Array<{ key: string; reason: string }>;
  pendingExamples: Array<{ key: string; reason: string }>;
}

export const CONFIRM_ABOVE = 200;
const FLUSH_EVERY = 25;
const EXAMPLES = 5;

export class SinkRefusedError extends Error {}
export class ImportDeclinedError extends Error {}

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

/** A ticket can quote anything, including a pasted token; none of it may reach a note or a sample. */
function scrub(note: JiraNote, jira: JiraClient): JiraNote {
  const metadata: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(note.metadata)) {
    metadata[name] = typeof value === 'string' ? jira.clean(value) : value;
  }
  return { title: jira.clean(note.title), text: jira.clean(note.text), metadata };
}

export async function retireSuperseded(sink: NoteSink, state: JiraImportState): Promise<void> {
  if (!sink.retire) return;
  for (const [key, ticket] of state.entries()) {
    if (!ticket.superseded?.length) continue;
    const left: string[] = [];
    for (const id of ticket.superseded) {
      const gone = await sink.retire(id).catch(error => {
        if (error instanceof SinkRefusedError) throw error;
        return false;
      });
      if (!gone) left.push(id);
    }
    state.set(key, { ...ticket, superseded: left.length ? left : undefined });
  }
}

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
    found: issues.length, created: 0, updated: 0, unchanged: 0, pending: 0, failed: 0,
    dryRun: options.dryRun, wouldWrite: 0, sample: null, failures: [], pendingExamples: [],
  };
  const fail = (key: string, error: unknown): void => {
    result.failed++;
    if (result.failures.length < EXAMPLES) {
      result.failures.push({ key, reason: jira.clean(error instanceof Error ? error.message : String(error)) });
    }
  };

  try {
    // A ticket is current only if its recorded note is still there and still that ticket's.
    const unchanged = issues.filter(issue => state.get(issue.key)?.updated === (issue.fields.updated ?? '') && state.get(issue.key)?.noteFormat === IMPORT_NOTE_FORMAT);
    const unchangedKeys = new Set(unchanged.map(issue => issue.key));
    const doubted = new Set<string>();
    if (sink?.verify && !options.dryRun && unchanged.length > 0) {
      const bad = await sink.verify(unchanged.map(issue => ({ key: issue.key, id: state.get(issue.key)!.id, area: areaFor(issue.key.split('-')[0]), titlePrefix: `${issue.key}:` })));
      for (const key of bad) doubted.add(key);
    }
    const todo = issues.filter(issue => !unchangedKeys.has(issue.key) || doubted.has(issue.key));
    result.unchanged = issues.length - todo.length;

    if (!options.dryRun && options.limit === undefined && todo.length > CONFIRM_ABOVE && options.confirm && !(await options.confirm(todo.length))) {
      throw new ImportDeclinedError(`Nothing was written. ${todo.length} notes were waiting; pass --limit, or --yes to go ahead.`);
    }

    // Only now, with the run confirmed, does anything at the destination change.
    if (sink && !options.dryRun) await retireSuperseded(sink, state);

    let done = result.unchanged;
    for (const issue of todo) {
      const known = doubted.has(issue.key) ? undefined : state.get(issue.key);
      try {
        const comments = await jira.newestComments(issue, COMMENTS_KEPT);
        const note = scrub(buildNote(issue, jira.site, comments), jira);
        if (options.dryRun || !sink) {
          result.wouldWrite++;
          if (known) result.updated++; else result.created++;
          result.sample ??= note;
        } else {
          const outcome = await sink.write(note, known);
          if (outcome.status === 'pending') {
            result.pending++;
            if (result.pendingExamples.length < EXAMPLES) result.pendingExamples.push({ key: issue.key, reason: outcome.reason ?? 'could not be updated' });
          } else {
            state.set(issue.key, { id: outcome.id, updated: issue.fields.updated ?? '', noteFormat: IMPORT_NOTE_FORMAT, ...(outcome.superseded?.length ? { superseded: outcome.superseded } : {}) });
            if (outcome.status === 'created') result.created++; else result.updated++;
          }
        }
      } catch (error) {
        if (error instanceof SinkRefusedError) throw error;
        fail(issue.key, error);
      }
      onProgress?.(++done, issues.length);
      if (done % FLUSH_EVERY === 0) state.flush();
    }
  } finally {
    if (!options.dryRun) state.flush();
  }
  return result;
}
