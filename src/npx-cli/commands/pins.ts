import { parseArgs, styleText } from 'node:util';
import { buildWorkerUrl, resolvePluginRoot } from '../../shared/worker-utils.js';
import { verifiedWorkerAuth } from '../../shared/worker-auth.js';
import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { currentBranch } from '../../shared/git-branch.js';
import { getProjectContext } from '../../utils/project-name.js';
import { PIN_WHY_MAX_LENGTH } from '../../shared/pin-limits.js';

const PIN_USAGE = 'Usage: npx memindex pin <id> [--why "<one line>"] [--branch <name> | --project-wide]';
const UNPIN_USAGE = 'Usage: npx memindex unpin <id> [--branch <name> | --project-wide | --all]  (default: this git branch)';
const UNPROMOTE_USAGE = 'Usage: npx memindex unpromote [--branch <name>]';

function fail(message: string, usage: string): never {
  console.error(styleText('red', message));
  console.error(usage);
  process.exit(1);
}

function noteIdFrom(positionals: string[], usage: string): number {
  const raw = positionals[0]?.replace(/^#/, '');
  if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) fail('Give the numeric id of a note.', usage);
  return Number(raw);
}

async function callWorker(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<{ status: number; json: any }> {
  if (!resolvePluginRoot()) {
    console.error(styleText('red', 'memindex is not installed.'));
    console.error(`Run: ${styleText('bold', 'npx memindex install')}`);
    process.exit(1);
  }
  try {
    const url = buildWorkerUrl(path);
    const response = await fetch(url, await verifiedWorkerAuth(url, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    }));
    const text = await response.text();
    let json: any;
    try { json = JSON.parse(text); } catch { json = { message: text }; }
    return { status: response.status, json };
  } catch (error: unknown) {
    if (isConnectionRefusedError(error)) {
      console.error(styleText('red', 'Worker is not running.'));
      console.error(`Start it with: ${styleText('bold', 'npx memindex start')}`);
    } else {
      console.error(styleText('red', `Request failed: ${error instanceof Error ? error.message : String(error)}`));
    }
    process.exit(1);
  }
}

function describeFailure(status: number, json: any): string {
  return json?.message ?? json?.error ?? `HTTP ${status}`;
}

export async function runPinCommand(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { why: { type: 'string' }, branch: { type: 'string' }, 'project-wide': { type: 'boolean' } },
    allowPositionals: true,
    strict: true,
  });
  const id = noteIdFrom(positionals, PIN_USAGE);
  const why = values.why?.replace(/\s+/g, ' ').trim();
  if (why && why.length > PIN_WHY_MAX_LENGTH) fail(`The reason is ${why.length} characters; the limit is ${PIN_WHY_MAX_LENGTH}.`, PIN_USAGE);
  if (values.branch && values['project-wide']) fail('Use --branch or --project-wide, not both.', PIN_USAGE);

  const branch = values['project-wide'] ? null : values.branch?.trim() || currentBranch(process.cwd());
  const { status, json } = await callWorker('POST', '/api/pins', { observationId: id, branch, cwd: process.cwd(), ...(why ? { why } : {}) });
  if (status >= 400) fail(`Could not pin #${id}: ${describeFailure(status, json)}`, PIN_USAGE);
  const scope = branch === null ? 'for the whole project' : `on branch ${branch}`;
  console.log(`${json.created ? 'Pinned' : 'Already pinned'} #${id} ${scope}.${json.pin?.why ? ` Why: ${json.pin.why}` : ''}`);
}

export async function runUnpinCommand(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { branch: { type: 'string' }, 'project-wide': { type: 'boolean' }, all: { type: 'boolean' } },
    allowPositionals: true,
    strict: true,
  });
  const id = noteIdFrom(positionals, UNPIN_USAGE);
  const chosen = [values.branch !== undefined, values['project-wide'], values.all].filter(Boolean).length;
  if (chosen > 1) fail('Use only one of --branch, --project-wide or --all.', UNPIN_USAGE);
  let query: string;
  if (values.all) query = 'all=true';
  else if (values['project-wide']) query = 'projectWide=true';
  else {
    const branch = values.branch !== undefined ? values.branch.trim() : currentBranch(process.cwd());
    if (!branch) fail('Could not tell which branch to unpin. Pass --branch, --project-wide or --all.', UNPIN_USAGE);
    query = `branch=${encodeURIComponent(branch)}`;
  }
  const { status, json } = await callWorker('DELETE', `/api/pins/${id}?${query}`);
  if (status >= 400) fail(`Could not unpin #${id}: ${describeFailure(status, json)}`, UNPIN_USAGE);
  console.log(json.removed > 0 ? `Unpinned #${id}.` : `#${id} had no matching pin.`);
}

export async function runUnpromoteCommand(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { branch: { type: 'string' } }, allowPositionals: false, strict: true });
  if (values.branch !== undefined && !values.branch.trim()) fail('The branch name is blank.', UNPROMOTE_USAGE);
  const projects = getProjectContext(process.cwd()).allProjects;
  const { status, json } = await callWorker('POST', '/api/pins/unpromote', { projects, ...(values.branch ? { branch: values.branch.trim() } : {}) });
  if (status >= 400) fail(`Could not restore pins: ${describeFailure(status, json)}`, UNPROMOTE_USAGE);
  console.log(json.restored > 0 ? `Put ${json.restored} pin${json.restored === 1 ? '' : 's'} back on their branch.` : 'No promoted pins to restore.');
}
