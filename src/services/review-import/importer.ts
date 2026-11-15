import { CONFIRM_ABOVE, ImportDeclinedError, retireSuperseded, SinkRefusedError, type NoteSink } from '../jira-import/importer.js';
import type { ImportNote } from '../jira-import/note.js';
import { IMPORT_NOTE_FORMAT, type JiraImportState } from '../jira-import/state.js';
import type { GitHubClient, PullRequestThreads, ReviewThread } from './github-client.js';
import { buildReviewNote, isRuling, reviewFingerprint, versionOf } from './note.js';

export interface ReviewImportOptions {
  owner: string;
  name: string;
  /** Where the notes live: the project the file-context hook looks in when the agent opens a file of this repo. */
  project: string;
  limit?: number;
  since?: string;
  dryRun: boolean;
  confirm?: (willWrite: number) => Promise<boolean>;
}

export interface ReviewImportResult {
  found: number;
  created: number;
  updated: number;
  unchanged: number;
  pending: number;
  failed: number;
  dryRun: boolean;
  wouldWrite: number;
  sample: ImportNote | null;
  failures: Array<{ key: string; reason: string }>;
  pendingExamples: Array<{ key: string; reason: string }>;
}

const FLUSH_EVERY = 25;
const EXAMPLES = 5;

interface Found {
  pr: PullRequestThreads;
  thread: ReviewThread;
}

export async function importReviewRulings(
  github: GitHubClient,
  sink: NoteSink | null,
  state: JiraImportState,
  options: ReviewImportOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<ReviewImportResult> {
  const repo = `${options.owner}/${options.name}`;
  const found: Found[] = [];
  collect: for await (const pr of github.pullRequests(options.owner, options.name, { since: options.since })) {
    for (const thread of pr.threads) {
      if (!isRuling(thread)) continue;
      found.push({ pr, thread });
      if (options.limit !== undefined && found.length >= options.limit) break collect;
    }
  }
  const result: ReviewImportResult = {
    found: found.length, created: 0, updated: 0, unchanged: 0, pending: 0, failed: 0,
    dryRun: options.dryRun, wouldWrite: 0, sample: null, failures: [], pendingExamples: [],
  };
  const fail = (key: string, error: unknown): void => {
    result.failed++;
    if (result.failures.length < EXAMPLES) result.failures.push({ key, reason: github.clean(error instanceof Error ? error.message : String(error)) });
  };
  const scrub = (note: ImportNote): ImportNote => {
    const metadata: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(note.metadata)) metadata[name] = typeof value === 'string' ? github.clean(value) : value;
    return { ...note, title: github.clean(note.title), text: github.clean(note.text), metadata };
  };

  try {
    const current = found.filter(item => state.get(item.thread.id)?.updated === versionOf(item.thread) && state.get(item.thread.id)?.noteFormat === IMPORT_NOTE_FORMAT);
    const currentIds = new Set(current.map(item => item.thread.id));
    const doubted = new Set<string>();
    if (sink?.verify && !options.dryRun && current.length > 0) {
      const bad = await sink.verify(current.map(item => ({ key: item.thread.id, id: state.get(item.thread.id)!.id, area: options.project, titlePrefix: 'Review ruling on ', fingerprint: reviewFingerprint(repo, item.thread.id) })));
      for (const id of bad) doubted.add(id);
    }
    const todo = found.filter(item => !currentIds.has(item.thread.id) || doubted.has(item.thread.id));
    result.unchanged = found.length - todo.length;

    if (!options.dryRun && options.limit === undefined && todo.length > CONFIRM_ABOVE && options.confirm && !(await options.confirm(todo.length))) {
      throw new ImportDeclinedError(`Nothing was written. ${todo.length} notes were waiting; pass --limit, or --yes to go ahead.`);
    }

    // Only now, with the run confirmed, does anything at the destination change.
    if (sink && !options.dryRun) await retireSuperseded(sink, state);

    let done = result.unchanged;
    for (const { pr, thread } of todo) {
      const known = doubted.has(thread.id) ? undefined : state.get(thread.id);
      try {
        const note = scrub(buildReviewNote(repo, options.project, pr, thread));
        if (options.dryRun || !sink) {
          result.wouldWrite++;
          if (known) result.updated++; else result.created++;
          result.sample ??= note;
        } else {
          const outcome = await sink.write(note, known);
          if (outcome.status === 'pending') {
            result.pending++;
            if (result.pendingExamples.length < EXAMPLES) result.pendingExamples.push({ key: `PR #${pr.number} ${thread.path}`, reason: outcome.reason ?? 'could not be updated' });
          } else {
            state.set(thread.id, { id: outcome.id, updated: versionOf(thread), noteFormat: IMPORT_NOTE_FORMAT, ...(outcome.superseded?.length ? { superseded: outcome.superseded } : {}) });
            if (outcome.status === 'created') result.created++; else result.updated++;
          }
        }
      } catch (error) {
        if (error instanceof SinkRefusedError) throw error;
        fail(`PR #${pr.number} ${thread.path}`, error);
      }
      onProgress?.(++done, found.length);
      if (done % FLUSH_EVERY === 0) state.flush();
    }
  } finally {
    if (!options.dryRun) state.flush();
  }
  return result;
}
