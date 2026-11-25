import { execFile } from 'node:child_process';
import { parseArgs, styleText } from 'node:util';
import { promisify } from 'node:util';
import { resolveDataDir } from '../../shared/paths.js';
import { ImportDeclinedError, SinkRefusedError } from '../../services/jira-import/importer.js';
import { JiraImportState } from '../../services/jira-import/state.js';
import { validateSince } from '../../services/jira-import/importer.js';
import { GitHubClient, GitHubError, parseRepo, readGitHubToken } from '../../services/review-import/github-client.js';
import { importReviewRulings, type ReviewImportResult } from '../../services/review-import/importer.js';
import { getProjectWriteContextAsync, parseOriginUrlToSlug } from '../../utils/project-name.js';
import { askToContinue, destination, UsageError } from './jira-import.js';

export const REVIEW_IMPORT_USAGE =
  'Usage: npx memindex import reviews --repo owner/name [--limit N] [--since YYYY-MM-DD] [--project NAME] [--dry-run] [--yes]';

const SAMPLE_CHARS = 700;
const STATE_FILE = 'review-import-state.json';
const git = promisify(execFile);

export interface ReviewArgs {
  repo: string;
  limit?: number;
  since?: string;
  project?: string;
  dryRun: boolean;
  yes: boolean;
}

export function parseReviewArgs(argv: string[]): ReviewArgs {
  let values: ReturnType<typeof parseArgs>['values'];
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        repo: { type: 'string' }, limit: { type: 'string' }, since: { type: 'string' }, project: { type: 'string' },
        'dry-run': { type: 'boolean' }, yes: { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError(REVIEW_IMPORT_USAGE);
  }
  const repo = String(values.repo ?? '').trim();
  if (!repo) throw new UsageError(`Say which GitHub repository to import.\n${REVIEW_IMPORT_USAGE}`);
  try { parseRepo(repo); } catch (error) { throw new UsageError((error as Error).message); }
  let limit: number | undefined;
  if (values.limit !== undefined) {
    limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new UsageError('--limit needs a whole number of 1 or more.');
  }
  let since: string | undefined;
  if (values.since !== undefined) {
    try { since = validateSince(String(values.since)); } catch (error) { throw new UsageError((error as Error).message); }
  }
  const project = typeof values.project === 'string' ? values.project.trim() : undefined;
  if (values.project !== undefined && !project) throw new UsageError('--project needs a name.');
  return { repo, limit, since, project, dryRun: values['dry-run'] === true, yes: values.yes === true };
}

/**
 * Rulings only show up when the agent opens a file if they sit in the project that checkout is known by.
 * Inside a checkout of this repository that is whatever MemIndex calls it there; anywhere else, owner/name.
 */
export async function defaultProject(repo: string, cwd: string = process.cwd()): Promise<string> {
  try {
    const { stdout } = await git('git', ['remote', 'get-url', 'origin'], { cwd, timeout: 5_000 });
    if (parseOriginUrlToSlug(stdout)?.toLowerCase() === repo.toLowerCase()) return (await getProjectWriteContextAsync(cwd)).primary;
  } catch {
    // Not a checkout, or no origin: fall through to the repository's own name.
  }
  return repo;
}

export function formatReviewReport(result: ReviewImportResult, project: string, label: string, cost = ''): string[] {
  const lines: string[] = [];
  const threads = `${result.found} review ruling${result.found === 1 ? '' : 's'}`;
  if (result.dryRun) {
    lines.push('Dry run. Nothing was written.');
    lines.push(`Found ${threads}: ${result.created} new, ${result.updated} changed, ${result.unchanged} unchanged.`);
    lines.push(`A real run would write ${result.wouldWrite} note${result.wouldWrite === 1 ? '' : 's'} (project ${project}).`);
    if (cost) lines.push(cost);
    if (result.sample) {
      const body = result.sample.text;
      lines.push('', 'Sample note:', body.length > SAMPLE_CHARS ? `${body.slice(0, SAMPLE_CHARS)}...` : body);
    }
  } else {
    lines.push(`Found ${threads}. Saved to ${label}: ${result.created} new, ${result.updated} updated, ${result.unchanged} unchanged${result.pending ? `, ${result.pending} not updated` : ''}${result.failed ? `, ${result.failed} failed` : ''}.`);
    if (result.created + result.updated > 0) lines.push(`Filed under project ${project}: they appear when an agent opens one of these files in a checkout MemIndex knows by that name (--project changes it).`);
  }
  if (result.found === 0) lines.push('No settled review threads were found. A ruling is a thread that was resolved or answered by a person.');
  for (const item of result.pendingExamples) lines.push(`  ${item.key}: not updated, ${item.reason}. It stays pending and is tried again on the next run.`);
  for (const failure of result.failures) lines.push(`  ${failure.key}: ${failure.reason}`);
  return lines;
}

export async function runReviewImportCommand(argv: string[]): Promise<void> {
  let github: GitHubClient | null = null;
  try {
    const args = parseReviewArgs(argv);
    const { owner, name } = parseRepo(args.repo);
    github = new GitHubClient(await readGitHubToken());
    const dest = destination();
    const project = args.project ?? await defaultProject(`${owner}/${name}`);
    const state = JiraImportState.open(resolveDataDir(), `${dest.target}|github:${owner}/${name}|${project}`, STATE_FILE);
    const showProgress = process.stderr.isTTY && !args.dryRun;
    const result = await importReviewRulings(
      github,
      args.dryRun ? null : dest.sink,
      state,
      { owner, name, project, limit: args.limit, since: args.since, dryRun: args.dryRun, confirm: args.yes ? undefined : askToContinue },
      showProgress ? (done, total) => { if (done % 10 === 0 || done === total) process.stderr.write(`\r  ${done}/${total}`); } : undefined,
    );
    if (showProgress) process.stderr.write('\n');
    for (const line of formatReviewReport(result, project, dest.label, dest.cost)) console.log(line);
    if (result.failed > 0) process.exit(1);
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const message = github ? github.clean(raw) : raw;
    if (error instanceof ImportDeclinedError) {
      console.error(message);
    } else if (error instanceof SinkRefusedError) {
      console.error(styleText('red', `${message} Nothing more was sent; run the import again, it skips what already arrived.`));
    } else if (error instanceof UsageError || error instanceof GitHubError) {
      console.error(styleText('red', message));
    } else {
      console.error(styleText('red', `The import stopped: ${message}`));
    }
    process.exit(1);
  }
}
