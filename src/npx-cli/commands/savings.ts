import { parseArgs, styleText } from 'node:util';
import { buildWorkerUrl, resolvePluginRoot } from '../../shared/worker-utils.js';
import { verifiedWorkerAuth } from '../../shared/worker-auth.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { getProjectContext } from '../../utils/project-name.js';
import { formatSavingsText } from '../../services/savings/format.js';
import type { SavingsReport } from '../../services/savings/SavingsReport.js';

const USAGE = 'Usage: npx memindex savings [--days <n>] [--project <name> | --here] [--json]';

function fail(message: string): never {
  console.error(styleText('red', message));
  console.error(USAGE);
  process.exit(1);
}

export async function runSavingsCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { days: { type: 'string' }, project: { type: 'string' }, here: { type: 'boolean' }, json: { type: 'boolean' } },
    allowPositionals: false,
    strict: true,
  });
  if (values.project && values.here) fail('Use --project or --here, not both.');
  const project = values.here ? getProjectContext(process.cwd()).primary : values.project?.trim();

  const params = new URLSearchParams();
  if (values.days !== undefined) params.set('days', values.days);
  if (project) params.set('project', project);

  if (!resolvePluginRoot()) {
    console.error(styleText('red', 'memindex is not installed.'));
    console.error(`Run: ${styleText('bold', 'npx memindex install')}`);
    process.exit(1);
  }

  let response: Response;
  try {
    const url = buildWorkerUrl(`/api/savings?${params}`);
    response = await fetch(url, await verifiedWorkerAuth(url, { method: 'GET' }));
  } catch (error: unknown) {
    if (isConnectionRefusedError(error)) {
      console.error(styleText('red', 'Worker is not running.'));
      console.error(`Start it with: ${styleText('bold', 'npx memindex start')}`);
    } else {
      console.error(styleText('red', `Request failed: ${error instanceof Error ? error.message : String(error)}`));
    }
    process.exit(1);
  }

  const body = await response.json().catch(() => ({})) as SavingsReport & { message?: string; error?: string };
  if (!response.ok) fail(`Could not read savings: ${body.message ?? body.error ?? `HTTP ${response.status}`}`);
  console.log(values.json ? JSON.stringify(body, null, 2) : formatSavingsText(body));
}
