import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs, styleText } from 'node:util';
import { applyProposals, DistillWriteError, keysIn } from '../../services/distill/apply.js';
import { MIN_NOTES } from '../../services/distill/group.js';
import { buildProposals, citeIds, type Proposal } from '../../services/distill/propose.js';
import { serverSource, SourceUnavailableError, workerSource, type DistillSource } from '../../services/distill/sources.js';
import { readServerConnectionSettings, selectRuntime } from '../../services/hooks/runtime-selector.js';
import { ServerClient } from '../../services/hooks/server-client.js';
import { getProjectContext } from '../../utils/project-name.js';

export const DISTILL_USAGE =
  'Usage: npx memindex distill [--project NAME] [--min-notes N] [--apply [--only 1,3 | --yes]]';

class UsageError extends Error {}

export interface DistillArgs {
  project?: string;
  minNotes: number;
  apply: boolean;
  only?: number[];
  yes: boolean;
}

export function parseDistillArgs(argv: string[]): DistillArgs {
  let values: ReturnType<typeof parseArgs>['values'];
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { project: { type: 'string' }, 'min-notes': { type: 'string' }, apply: { type: 'boolean' }, only: { type: 'string' }, yes: { type: 'boolean' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError(DISTILL_USAGE);
  }
  const minNotes = values['min-notes'] === undefined ? MIN_NOTES : Number(values['min-notes']);
  if (!Number.isInteger(minNotes) || minNotes < 2) throw new UsageError('--min-notes needs a whole number of 2 or more.');
  const apply = values.apply === true;
  if (!apply && (values.only !== undefined || values.yes === true)) throw new UsageError('--only and --yes only make sense with --apply.');
  let only: number[] | undefined;
  if (values.only !== undefined) {
    only = String(values.only).split(',').map(part => Number(part.trim()));
    if (only.some(n => !Number.isInteger(n) || n < 1)) throw new UsageError('--only takes item numbers like 1,3.');
  }
  if (only && values.yes === true) throw new UsageError('Use --only or --yes, not both.');
  return { project: typeof values.project === 'string' ? values.project.trim() || undefined : undefined, minNotes, apply, only, yes: values.yes === true };
}

function repoRoot(): string {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || process.cwd();
  } catch {
    return process.cwd();
  }
}

function describe(proposal: Proposal, position: number, titles: Map<string, string>): string[] {
  const head = proposal.kind === 'rule'
    ? `${position}. Rule: ${proposal.rule}`
    : `${position}. Skill: ${proposal.name}  (.claude/skills/${proposal.name}/SKILL.md)`;
  const lines = [head, `   from notes ${citeIds(proposal.noteIds)}:`, ...proposal.noteIds.slice(0, 8).map(id => `     #${id} ${titles.get(id) ?? ''}`.trimEnd())];
  if (proposal.kind === 'skill') proposal.steps.forEach((step, i) => lines.push(`   ${i + 1}. ${step}`));
  return lines;
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

export async function runDistill(args: DistillArgs, source: DistillSource, project: string, root: string, log: (line?: string) => void = console.log): Promise<number> {
  log(`Reading notes for "${project}" from ${source.label}...`);
  const notes = await source.load();
  const groups = notes.length >= args.minNotes ? await source.group(notes, args.minNotes) : [];
  log(`Looked at ${notes.length} decision, fix and procedure notes, ${source.grouping}.`);
  if (source.limitNote) log(source.limitNote);
  log('No AI writer model is called. Rules use the oldest decision\'s title, or a decision the notes state, or else the oldest fix\'s title; skills use the latest procedure.');
  const targets = ['CLAUDE.md', ...(lstatSync(join(root, 'AGENTS.md'), { throwIfNoEntry: false }) ? ['AGENTS.md'] : [])];
  const haveIn = targets.map(file => (existsSync(join(root, file)) ? keysIn(readFileSync(join(root, file), 'utf8')) : new Set<string>()));
  const written = (key: string) => haveIn.every(keys => keys.has(key));
  const all = buildProposals(groups, new Map(notes.map(note => [note.id, note])), args.minNotes);
  const fresh = all.filter(proposal => !(proposal.kind === 'rule' && written(proposal.key)) && !(proposal.kind === 'skill' && existsSync(join(root, '.claude', 'skills', proposal.name, 'SKILL.md'))));
  const known = all.length - fresh.length;
  if (fresh.length === 0) {
    log(known > 0 ? `Nothing new: ${known} pattern${known === 1 ? ' is' : 's are'} already written down.` : `No pattern yet. A rule needs at least ${args.minNotes} notes that say the same thing.`);
    return 0;
  }
  log();
  log(`Found ${fresh.length} thing${fresh.length === 1 ? '' : 's'} worth writing down${known ? ` (${known} more already written)` : ''}:`);
  log();
  const titles = new Map(notes.map(note => [note.id, note.title]));
  fresh.forEach((proposal, index) => describe(proposal, index + 1, titles).forEach(line => log(line)));
  log();
  if (!args.apply) {
    log(`Nothing was written. To choose what to keep: npx memindex distill --apply   (without a keyboard: --apply --only 1,3 or --apply --yes)`);
    return 0;
  }
  let chosen: Proposal[];
  if (args.only) {
    const bad = args.only.filter(n => n > fresh.length);
    if (bad.length) throw new UsageError(`There is no item ${bad.join(', ')}; the choices are 1 to ${fresh.length}. Nothing was written.`);
    chosen = args.only.map(n => fresh[n - 1]);
  } else if (args.yes) {
    chosen = fresh;
  } else if (process.stdin.isTTY && process.stderr.isTTY) {
    chosen = [];
    for (const [index, proposal] of fresh.entries()) {
      if (await ask(`Write item ${index + 1} (${proposal.kind})? [y/N] `)) chosen.push(proposal);
    }
  } else {
    throw new UsageError('There is no keyboard to ask, so say what to write: --apply --only 1,3 (or --apply --yes for all). Nothing was written.');
  }
  if (chosen.length === 0) {
    log('Nothing was written.');
    return 0;
  }
  const result = applyProposals(root, chosen, targets);
  if (result.rulesAdded.length) log(`Added ${result.rulesAdded.length} rule${result.rulesAdded.length === 1 ? '' : 's'} to ${result.files.join(' and ')}, inside the MemIndex section. Nothing else in the file was touched.`);
  for (const { link, target } of result.linksPreserved) log(`Kept ${link} as a symbolic link; updated ${target}.`);
  for (const file of result.skillsWritten) log(`Wrote ${file}`);
  for (const file of result.skillsSkipped) log(`Left ${file} alone: it already exists.`);
  return 0;
}

export async function runDistillCommand(argv: string[]): Promise<void> {
  try {
    const args = parseDistillArgs(argv);
    const root = repoRoot();
    const project = args.project ?? getProjectContext(process.cwd()).primary;
    let source: DistillSource;
    let name = project;
    if (selectRuntime() === 'server') {
      const { serverBaseUrl, apiKey, projectId } = readServerConnectionSettings();
      if (!serverBaseUrl || !apiKey || !projectId) throw new UsageError('This machine is set to use a MemIndex server, but the server address, key or project is missing.');
      source = serverSource(new ServerClient({ serverBaseUrl, apiKey }), projectId);
      name = projectId;
    } else {
      source = workerSource(project);
    }
    process.exit(await runDistill(args, source, name, root));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UsageError || error instanceof SourceUnavailableError || error instanceof DistillWriteError) {
      console.error(styleText('red', message));
    } else {
      console.error(styleText('red', `Distill stopped: ${message}`));
    }
    process.exit(1);
  }
}
