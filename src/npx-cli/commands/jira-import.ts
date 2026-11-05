import { parseArgs, styleText } from 'node:util';
import { USER_SETTINGS_PATH, resolveDataDir } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { readServerConnectionSettings, selectRuntime } from '../../services/hooks/runtime-selector.js';
import { ServerClient } from '../../services/hooks/server-client.js';
import { importJiraTickets, SinkRefusedError, validateSince, type JiraImportResult, type NoteSink } from '../../services/jira-import/importer.js';
import { JiraClient, JiraError, normalizeBaseUrl, type JiraCredentials } from '../../services/jira-import/jira-client.js';
import { areaFor } from '../../services/jira-import/note.js';
import { redact, secretsFor } from '../../services/jira-import/redact.js';
import { buildWorkerUrl } from '../../shared/worker-utils.js';
import { serverSink, workerSink } from '../../services/jira-import/sinks.js';
import { JiraImportState } from '../../services/jira-import/state.js';

export const JIRA_IMPORT_USAGE =
  'Usage: npx memindex import jira --project KEY [--limit N] [--since YYYY-MM-DD] [--dry-run] [--jql "..."]';

const SAMPLE_CHARS = 700;
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;

class UsageError extends Error {}

export interface JiraArgs {
  project: string;
  limit?: number;
  since?: string;
  jql?: string;
  dryRun: boolean;
}

export function parseJiraArgs(argv: string[]): JiraArgs {
  let values: ReturnType<typeof parseArgs>['values'];
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        project: { type: 'string' }, limit: { type: 'string' }, since: { type: 'string' },
        jql: { type: 'string' }, 'dry-run': { type: 'boolean' },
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
  return { project, limit, since, jql, dryRun: values['dry-run'] === true };
}

export function readJiraCredentials(env: NodeJS.ProcessEnv = process.env, settingsPath: string = USER_SETTINGS_PATH): JiraCredentials {
  // MEMINDEX_JIRA_* may come from the environment or settings.json; loadFromFile reads both.
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath, true, { readOnly: true });
  const pick = (...candidates: Array<string | undefined>) => candidates.map(c => (c ?? '').trim()).find(Boolean) ?? '';
  const credentials = {
    baseUrl: pick(env.JIRA_BASE_URL, settings.MEMINDEX_JIRA_BASE_URL),
    email: pick(env.JIRA_EMAIL, settings.MEMINDEX_JIRA_EMAIL),
    token: pick(env.JIRA_API_TOKEN, settings.MEMINDEX_JIRA_API_TOKEN),
  };
  const missing = [
    !credentials.baseUrl && 'JIRA_BASE_URL (or MEMINDEX_JIRA_BASE_URL)',
    !credentials.email && 'JIRA_EMAIL (or MEMINDEX_JIRA_EMAIL)',
    !credentials.token && 'JIRA_API_TOKEN (or MEMINDEX_JIRA_API_TOKEN)',
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new UsageError(`Missing ${missing.join(', ')}. Set them in the environment, or as settings in ~/.memindex/settings.json.`);
  }
  return credentials;
}

interface Destination {
  sink: NoteSink;
  target: string;
  label: string;
}

function destination(): Destination {
  if (selectRuntime() === 'server') {
    const { serverBaseUrl, apiKey, projectId } = readServerConnectionSettings();
    if (!serverBaseUrl || !apiKey || !projectId) {
      throw new UsageError('This machine is set to use a MemIndex server, but the server address, key or project is missing. Nothing was imported.');
    }
    return {
      sink: serverSink(new ServerClient({ serverBaseUrl, apiKey }), projectId),
      target: `server:${serverBaseUrl}|${projectId}`,
      label: 'your MemIndex server',
    };
  }
  return { sink: workerSink(), target: `worker:${buildWorkerUrl('')}`, label: 'this machine' };
}

export function formatJiraReport(result: JiraImportResult, area: string, label: string): string[] {
  const lines: string[] = [];
  if (result.dryRun) {
    lines.push('Dry run. Nothing was written.');
    lines.push(`Found ${result.found} ticket${result.found === 1 ? '' : 's'}: ${result.created} new, ${result.updated} changed, ${result.unchanged} unchanged.`);
    lines.push(`A real run would write ${result.wouldWrite} note${result.wouldWrite === 1 ? '' : 's'}${area ? ` (area ${area})` : ''}.`);
    if (result.sample) {
      const body = result.sample.text;
      lines.push('', 'Sample note:', body.length > SAMPLE_CHARS ? `${body.slice(0, SAMPLE_CHARS)}...` : body);
    }
  } else {
    lines.push(`Found ${result.found} ticket${result.found === 1 ? '' : 's'}. Saved to ${label}: ${result.created} new, ${result.updated} updated, ${result.unchanged} unchanged${result.failed ? `, ${result.failed} failed` : ''}.`);
  }
  if (result.found === 0) lines.push('No tickets matched. Check the project key, and that this Jira account can see the project.');
  for (const failure of result.failures) lines.push(`  ${failure.key}: ${failure.reason}`);
  return lines;
}

export async function runJiraImportCommand(argv: string[]): Promise<void> {
  let secrets: string[] = [];
  try {
    const args = parseJiraArgs(argv);
    const credentials = readJiraCredentials();
    secrets = secretsFor(credentials.email, credentials.token);
    normalizeBaseUrl(credentials.baseUrl);
    const jira = new JiraClient(credentials);
    const dest = destination();
    const state = JiraImportState.open(resolveDataDir(), `${dest.target}|${new URL(jira.site).host}`);
    const showProgress = process.stderr.isTTY && !args.dryRun;
    const result = await importJiraTickets(
      jira,
      args.dryRun ? null : dest.sink,
      state,
      { projectKey: args.project, limit: args.limit, since: args.since, jql: args.jql, dryRun: args.dryRun },
      showProgress ? (done, total) => { if (done % 10 === 0 || done === total) process.stderr.write(`\r  ${done}/${total}`); } : undefined,
    );
    if (showProgress) process.stderr.write('\n');
    for (const line of formatJiraReport(result, args.project ? areaFor(args.project) : '', dest.label)) console.log(line);
    if (result.failed > 0) process.exit(1);
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error), secrets);
    if (error instanceof UsageError) {
      console.error(styleText('red', message));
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
