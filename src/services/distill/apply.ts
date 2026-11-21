import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { citeIds, type Proposal, type RuleProposal, type SkillProposal } from './propose.js';

export const SECTION_START = '<!-- memindex:distill:start -->';
export const SECTION_END = '<!-- memindex:distill:end -->';
const SKILL_STAMP = '<!-- written by npx memindex distill -->';
const HEADING = '## Project rules from memory';
const INTRO = '_Added by `npx memindex distill` after you approved each line. Each line names the notes it came from. Edit or delete lines freely; MemIndex only ever adds below, and only between the two marker comments._';

export class DistillWriteError extends Error {}

export function ruleLine(proposal: RuleProposal): string {
  return `- ${proposal.rule}. (from notes ${citeIds(proposal.noteIds)}) <!-- distill:${proposal.key} -->`;
}

/** Which proposals a file already carries, read from the marker comments inside the section. */
export function keysIn(content: string): Set<string> {
  const start = content.indexOf(SECTION_START);
  const end = content.indexOf(SECTION_END);
  if (start === -1 || end === -1 || end < start) return new Set();
  return new Set([...content.slice(start, end).matchAll(/<!-- distill:([^\s>]+) -->/g)].map(match => match[1]));
}

/**
 * Adds lines to the marked section and returns the new text. Everything outside the markers
 * comes back byte for byte. Broken markers (one missing, repeated or out of order) are an
 * error: guessing where the section ends could overwrite your own text.
 */
export function spliceSection(content: string, lines: string[]): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const starts = content.split(SECTION_START).length - 1;
  const ends = content.split(SECTION_END).length - 1;
  if (starts === 0 && ends === 0) {
    const block = [SECTION_START, HEADING, '', INTRO, '', ...lines, SECTION_END].join(eol) + eol;
    if (content.length === 0) return block;
    return `${content}${content.endsWith('\n') ? '' : eol}${eol}${block}`;
  }
  const start = content.indexOf(SECTION_START);
  const end = content.indexOf(SECTION_END);
  if (starts !== 1 || ends !== 1 || end < start) {
    throw new DistillWriteError(`The MemIndex section markers are damaged (expected one ${SECTION_START} before one ${SECTION_END}). Nothing was written. Fix or remove them and run again.`);
  }
  const before = content.slice(0, end);
  const lead = before.endsWith('\n') ? '' : eol;
  return `${before}${lead}${lines.join(eol)}${eol}${content.slice(end)}`;
}

function writeAtomic(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.memindex-tmp-${randomUUID()}`;
  writeFileSync(temp, content, { flag: 'wx' });
  try {
    renameSync(temp, file);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

// New files still need their existing parents resolved. A broken link is not a
// missing file: realpath must fail rather than letting an atomic rename replace it.
function resolveDestination(file: string): string {
  if (lstatSync(file, { throwIfNoEntry: false })) return realpathSync(file);
  return join(resolveDestination(dirname(file)), basename(file));
}

function destinationWithin(root: string, file: string, shown: string): string {
  let destination: string;
  try {
    destination = resolveDestination(file);
  } catch {
    throw new DistillWriteError(`Cannot resolve the destination for ${shown}. Check for broken symbolic links or inaccessible folders. Nothing was written.`);
  }
  if (!destination.startsWith(root + sep)) {
    throw new DistillWriteError(`Refusing to write ${shown}: its destination is outside the repository. Nothing was written.`);
  }
  return destination;
}

export function skillFileText(skill: SkillProposal): string {
  return [
    '---',
    `name: ${skill.name}`,
    `description: ${JSON.stringify(`${skill.description}. Use when this comes up again.`)}`,
    '---',
    SKILL_STAMP,
    '',
    `# ${skill.description}`,
    '',
    ...skill.steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    `Distilled from notes ${citeIds(skill.noteIds)}. Check each step still holds before relying on it.`,
    '',
  ].join('\n');
}

export interface ApplyResult {
  rulesAdded: string[];
  alreadyThere: string[];
  skillsWritten: string[];
  skillsSkipped: string[];
  files: string[];
  linksPreserved: Array<{ link: string; target: string }>;
}

/** Writes only the approved proposals. Rules go into the marked section of each target file; skills each get their own new file. */
export function applyProposals(root: string, approved: Proposal[], targets: string[]): ApplyResult {
  const result: ApplyResult = { rulesAdded: [], alreadyThere: [], skillsWritten: [], skillsSkipped: [], files: [], linksPreserved: [] };
  const realRoot = realpathSync(root);
  const rules = approved.filter((proposal): proposal is RuleProposal => proposal.kind === 'rule');
  // Work out every file's new text first: a damaged section in one file must stop the run before any file is written.
  const plan: Array<{ target: string; file: string; content: string }> = [];
  const added = new Set<string>();
  for (const target of targets) {
    const file = destinationWithin(realRoot, resolve(realRoot, target), target);
    const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const have = keysIn(current);
    const fresh = rules.filter(rule => !have.has(rule.key));
    for (const rule of fresh) added.add(rule.key);
    if (fresh.length > 0) {
      plan.push({ target, file, content: spliceSection(current, fresh.map(ruleLine)) });
      if (file !== resolve(realRoot, target)) result.linksPreserved.push({ link: target, target: relative(realRoot, file) });
    }
  }
  for (const rule of rules) (added.has(rule.key) ? result.rulesAdded : result.alreadyThere).push(rule.key);
  const skillsRoot = resolve(realRoot, '.claude', 'skills');
  const skillPlan: Array<{ shown: string; file: string; content: string }> = [];
  for (const skill of approved.filter((proposal): proposal is SkillProposal => proposal.kind === 'skill')) {
    const requested = resolve(skillsRoot, skill.name, 'SKILL.md');
    if (!requested.startsWith(skillsRoot + sep)) throw new DistillWriteError(`Refusing to write outside .claude/skills: ${skill.name}`);
    const shown = `.claude/skills/${skill.name}/SKILL.md`;
    const file = destinationWithin(realRoot, requested, shown);
    if (existsSync(file)) result.skillsSkipped.push(shown);
    else skillPlan.push({ shown, file, content: skillFileText(skill) });
  }
  // If any write fails part way, put back what was already written so a half-applied choice is never left behind.
  const undo: Array<() => void> = [];
  try {
    for (const { target, file, content } of plan) {
      const before = existsSync(file) ? readFileSync(file, 'utf8') : null;
      writeAtomic(file, content);
      undo.push(() => (before === null ? unlinkSync(file) : writeFileSync(file, before)));
      result.files.push(target);
    }
    for (const { shown, file, content } of skillPlan) {
      writeAtomic(file, content);
      undo.push(() => unlinkSync(file));
      result.skillsWritten.push(shown);
    }
  } catch (error) {
    for (const restore of undo.reverse()) { try { restore(); } catch { /* best effort */ } }
    throw new DistillWriteError(`Writing failed, so the files were put back as they were: ${error instanceof Error ? error.message : String(error)}`);
  }
  return result;
}
