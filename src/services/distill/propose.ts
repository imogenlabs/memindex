import { type DistillNote } from './group.js';

export type Proposal = RuleProposal | SkillProposal;

interface Base {
  /** Stable across runs: the oldest note in the group, which never changes as the group grows. */
  key: string;
  noteIds: string[];
}
export interface RuleProposal extends Base { kind: 'rule'; rule: string }
export interface SkillProposal extends Base { kind: 'skill'; name: string; description: string; steps: string[] }

const RULE_MAX = 200;
const MIN_STEPS = 3;
const STEP_LINE = /^\s*(?:\d{1,2}[.)]|step\s*\d{1,2}\s*[:.)-])\s+(\S.*)$/i;

export function extractSteps(text: string): string[] {
  const steps = text.split(/\r?\n/).map(line => STEP_LINE.exec(line)?.[1].trim()).filter((step): step is string => !!step);
  return steps.length >= MIN_STEPS ? steps : [];
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function ruleText(note: DistillNote): string {
  let rule = oneLine(note.title.replace(/^(decision|decided|fix(ed)?|bugfix)\s*[:\-]\s*/i, ''));
  if (!rule) rule = oneLine(note.text.split(/(?<=[.!?])\s/)[0] ?? '');
  rule = rule.replace(/[.\s]+$/, '');
  rule = rule.charAt(0).toUpperCase() + rule.slice(1);
  return rule.length > RULE_MAX ? `${rule.slice(0, RULE_MAX - 1).trimEnd()}…` : rule;
}

/** A decision written out in a note's text ("Decision: ...", "the stated decision is to ...", "decided to ..."), worded as a rule. */
export function statedDecision(text: string): string {
  const match = /\b(?:decision\s*(?:[:\-]|(?:was|is)\s+(?:to\s+)?)|decided\s+to\s+)\s*([^.!?\n]+)/i.exec(text);
  if (!match) return '';
  const rule = oneLine(match[1]).replace(/[,;\s]+$/, '');
  if (rule.length < 8) return '';
  const capped = rule.charAt(0).toUpperCase() + rule.slice(1);
  return capped.length > RULE_MAX ? `${capped.slice(0, RULE_MAX - 1).trimEnd()}…` : capped;
}

export function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'procedure';
}

export function citeIds(ids: string[]): string {
  const shown = ids.slice(0, 8).map(id => `#${id}`).join(', ');
  return ids.length > 8 ? `${shown} and ${ids.length - 8} more` : shown;
}

/**
 * Turns groups of notes into proposals. A group where several notes carry the same kind of
 * numbered procedure becomes a skill; a group of decisions or fixes becomes one rule line.
 * Rules use the oldest decision's title; with no decision note, a decision stated in the notes' text; else the oldest fix's title.
 * The oldest note in the whole group still supplies the stable key.
 */
export function buildProposals(groups: string[][], notes: Map<string, DistillNote>, minNotes: number): Proposal[] {
  const proposals: Proposal[] = [];
  for (const ids of groups) {
    const members = ids.map(id => notes.get(id)).filter((note): note is DistillNote => !!note).sort((a, b) => a.epoch - b.epoch || Number(a.id) - Number(b.id));
    if (members.length < minNotes) continue;
    const key = `note-${members[0].id}`;
    const noteIds = members.map(note => note.id).sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
    const withSteps = members.filter(note => extractSteps(`${note.text}`).length > 0);
    if (withSteps.length >= minNotes) {
      const source = withSteps[withSteps.length - 1];
      const rule = ruleText(source);
      proposals.push({ kind: 'skill', key, noteIds, name: slugify(rule), description: rule, steps: extractSteps(source.text) });
      continue;
    }
    const decisive = members.filter(note => note.type === 'decision' || note.type === 'bugfix');
    if (decisive.length < minNotes) continue;
    // A decision note's title first; then a decision stated in the notes' text (oldest first); then the oldest fix's title.
    const decision = decisive.find(note => note.type === 'decision');
    const stated = decision ? '' : members.map(note => statedDecision(note.text)).find(Boolean) ?? '';
    const rule = stated || ruleText(decision ?? decisive[0]);
    if (rule) proposals.push({ kind: 'rule', key, noteIds, rule });
  }
  return proposals;
}
