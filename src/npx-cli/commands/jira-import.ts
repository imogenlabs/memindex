import { statSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseArgs, styleText } from 'node:util';
import { USER_SETTINGS_PATH, resolveDataDir } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { readServerConnectionSettings, selectRuntime } from '../../services/hooks/runtime-selector.js';
import { ServerClient } from '../../services/hooks/server-client.js';
import { CONFIRM_ABOVE, ImportDeclinedError, importJiraTickets, SinkRefusedError, validateSince, type JiraImportResult, type NoteSink } from '../../services/jira-import/importer.js';
import { JiraClient, JiraError, type JiraCredentials } from '../../services/jira-import/jira-client.js';
import { areaFor } from '../../services/jira-import/note.js';
import { redact, secretsFor } from '../../services/jira-import/redact.js';
import { buildWorkerUrl } from '../../shared/worker-utils.js';
import { serverSink, workerSink } from '../../services/jira-import/sinks.js';
import { JiraImportState } from '../../services/jira-import/state.js';

export const JIRA_IMPORT_USAGE =
  'Usage: npx memindex import jira --project KEY [--limit N] [--since YYYY-MM-DD] [--dry-run] [--jql "..."] [--yes] [--allow-other-host]';

const SAMPLE_CHARS = 700;
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;

export class UsageError extends Error {}

export interface JiraArgs {
  project: string;
  limit?: number;
  since?: string;
  jql?: string;
  dryRun: boolean;
  yes: boolean;
  allowOtherHost: boolean;
}

export function parseJiraArgs(argv: string[]): JiraArgs {
  let values: ReturnType<typeof parseArgs>['values'];
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        project: { type: 'string' }, limit: { type: 'string' }, since: { type: 'string' },
        jql: { type: 'string' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean' }, 'allow-other-host': { type: 'boolean' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError(JIRA_IMPORT_USAGE);
  }
  const project = String(values.project ?? '').trim();
  const jql = typeof values.jql === 'string' ? values.jql.trim() : undefined;
  if (!project && !jql) throw new UsageError(`Say which Jira project to import.\n${JIRA_IMPORT_USAGE}`);
  if (project && !PROJECT_KEY.test(project)) throw new UsageError(`"${project}" is not a Jira project key (letters, digits and underscores, like AMEM).`);
  let limit: number | undefined;
  if (values.limit !== undefined) {
    limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new UsageError('--limit needs a whole number of 1 or more.');
  }
  let since: string | undefined;
  if (values.since !== undefined) {
    try { since = validateSince(String(values.since)); } catch (error) { throw new UsageError((error as Error).message); }
  }
  return { project, limit, since, jql, dryRun: values['dry-run'] === true, yes: values.yes === true, allowOtherHost: values['allow-other-host'] === true };
}

const JIRA_VARS = ['JIRA_BASE_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN'] as const;
const SETTING_NAMES = ['MEMINDEX_JIRA_BASE_URL', 'MEMINDEX_JIRA_EMAIL', 'MEMINDEX_JIRA_API_TOKEN'] as const;

/**
 * Takes the site, email and token from ONE place, never field by field: the JIRA_* environment
 * variables, else the MEMINDEX_JIRA_* environment variables, else settings.json. The first place
 * that has any of the three must have all three, so a stored token can never be sent to a site
 * named somewhere else.
 */
export function readJiraCredentials(env: NodeJS.ProcessEnv = process.env, settingsPath: string = USER_SETTINGS_PATH): JiraCredentials {
  const read = (names: readonly string[], from: (name: string) => string | undefined) => names.map(name => (from(name) ?? '').trim());
  const fromFile = () => {
    const settings = SettingsDefaultsManager.loadFromFile(settingsPath, false, { readOnly: true });
    return (name: string) => (settings as unknown as Record<string, string>)[name];
  };
  const sources: Array<{ label: string; names: readonly string[]; values: () => string[] }> = [
    { label: 'the JIRA_* environment variables', names: JIRA_VARS, values: () => read(JIRA_VARS, name => env[name]) },
    { label: 'the MEMINDEX_JIRA_* environment variables', names: SETTING_NAMES, values: () => read(SETTING_NAMES, name => env[name]) },
    { label: 'settings.json', names: SETTING_NAMES, values: () => read(SETTING_NAMES, fromFile()) },
  ];
  for (const source of sources) {
    const values = source.values();
    if (values.every(value => !value)) continue;
    const missing = source.names.filter((_, index) => !values[index]);
    if (missing.length > 0) {
      throw new UsageError(`${source.label} are only partly set (missing ${missing.join(', ')}). Set all three there, or none of them, so credentials never mix between places.`);
    }
    if (source.label === 'settings.json') requirePrivateFile(settingsPath);
    return { baseUrl: values[0], email: values[1], token: values[2] };
  }
  throw new UsageError('Missing Jira login. Set JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN (or the MEMINDEX_JIRA_* settings). How: https://memindex.ai/docs/import-jira#connect-your-jira-first');
}

function requirePrivateFile(file: string): void {
  if (process.platform === 'win32') return;
  const mode = statSync(file).mode;
  if ((mode & 0o077) !== 0) {
    throw new UsageError(`${file} holds your Jira token but other users can read it. Run: chmod 600 ${file}`);
  }
}

export interface Destination {
  sink: NoteSink;
  cost: string;
  target: string;
  label: string;
}

export function destination(): Destination {
  if (selectRuntime() === 'server') {
    const { serverBaseUrl, apiKey, projectId } = readServerConnectionSettings();
    if (!serverBaseUrl || !apiKey || !projectId) {
      throw new UsageError('This machine is set to use a MemIndex server, but the server address, key or project is missing. Nothing was imported.');
    }
    return {
      sink: serverSink(new ServerClient({ serverBaseUrl, apiKey }), projectId),
      target: `server:${serverBaseUrl}|${projectId}`,
      label: 'your MemIndex server',
      cost: 'Each note counts against your MemIndex hosting note allowance.',
    };
  }
  return { sink: workerSink(), target: `worker:${buildWorkerUrl('')}`, label: 'this machine',
    cost: 'Notes are stored as written: no AI writer model is called. Search vectors are computed on this machine.' };
}

export function formatJiraReport(result: JiraImportResult, area: string, label: string, cost = ''): string[] {
  const lines: string[] = [];
  if (result.dryRun) {
    lines.push('Dry run. Nothing was written.');
    lines.push(`Found ${result.found} ticket${result.found === 1 ? '' : 's'}: ${result.created} new, ${result.updated} changed, ${result.unchanged} unchanged.`);
    lines.push(`A real run would write ${result.wouldWrite} note${result.wouldWrite === 1 ? '' : 's'}${area ? ` (area ${area})` : ''}.`);
    if (cost) lines.push(cost);
    if (result.sample) {
      const body = result.sample.text;
      lines.push('', 'Sample note:', body.length > SAMPLE_CHARS ? `${body.slice(0, SAMPLE_CHARS)}...` : body);
    }
  } else {
    lines.push(`Found ${result.found} ticket${result.found === 1 ? '' : 's'}. Saved to ${label}: ${result.created} new, ${result.updated} updated, ${result.unchanged} unchanged${result.pending ? `, ${result.pending} not updated` : ''}${result.failed ? `, ${result.failed} failed` : ''}.`);
  }
  if (result.found === 0) lines.push('No tickets matched. Check the project key, and that this Jira account can see the project.');
  for (const item of result.pendingExamples) lines.push(`  ${item.key}: not updated, ${item.reason}. It stays pending and is tried again on the next run.`);
  for (const failure of result.failures) lines.push(`  ${failure.key}: ${failure.reason}`);
  return lines;
}

export async function askToContinue(willWrite: number): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`This will write ${willWrite} notes (more than ${CONFIRM_ABOVE}) and has no --limit. Continue? [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

export async function runJiraImportCommand(argv: string[]): Promise<void> {
  let secrets: string[] = [];
  try {
    const args = parseJiraArgs(argv);
    const credentials = readJiraCredentials();
    secrets = secretsFor(credentials.email, credentials.token);
    const jira = new JiraClient(credentials, fetch, { allowAnyHost: args.allowOtherHost });
    const dest = destination();
    const state = JiraImportState.open(resolveDataDir(), `${dest.target}|${new URL(jira.site).host}`);
    const showProgress = process.stderr.isTTY && !args.dryRun;
    const result = await importJiraTickets(
      jira,
      args.dryRun ? null : dest.sink,
      state,
      { projectKey: args.project, limit: args.limit, since: args.since, jql: args.jql, dryRun: args.dryRun, confirm: args.yes ? undefined : askToContinue },
      showProgress ? (done, total) => { if (done % 10 === 0 || done === total) process.stderr.write(`\r  ${done}/${total}`); } : undefined,
    );
    if (showProgress) process.stderr.write('\n');
    for (const line of formatJiraReport(result, args.project ? areaFor(args.project) : '', dest.label, dest.cost)) console.log(line);
    if (result.failed > 0) process.exit(1);
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error), secrets);
    if (error instanceof UsageError) {
      console.error(styleText('red', message));
    } else if (error instanceof ImportDeclinedError) {
      console.error(message);
    } else if (error instanceof SinkRefusedError) {
      console.error(styleText('red', `${message} Nothing more was sent; run the import again, it skips what already arrived.`));
    } else if (error instanceof JiraError) {
      console.error(styleText('red', message));
    } else {
      console.error(styleText('red', `The import stopped: ${message}`));
    }
    process.exit(1);
  }
}
