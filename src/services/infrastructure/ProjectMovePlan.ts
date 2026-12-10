import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveDataDirFrom } from '../../shared/data-dir.js';

export interface MoveEvidenceRules {
  paths: string[];
  keys: string[];
  words: string[];
}
export interface ProjectMoveRules {
  target: MoveEvidenceRules;
  source: MoveEvidenceRules;
  minScore: number;
  minShare: number;
}
export type MoveClass = 'move' | 'stay' | 'undecided';
export interface MoveEvidence {
  kind: 'path' | 'key' | 'word';
  rule: string;
  value: string;
}
export interface SessionMovePlan {
  sessionId: string;
  sessionDbId: number | null;
  contentSessionId: string | null;
  memorySessionId: string | null;
  dateRange: { from: string | null; to: string | null };
  noteCount: number;
  summaryCount: number;
  promptCount: number;
  targetScore: number;
  sourceScore: number;
  targetShare: number | null;
  targetEvidence: MoveEvidence[];
  sourceEvidence: MoveEvidence[];
  classification: MoveClass;
  reason: string;
}
export interface ProjectMovePlan {
  dryRun: true;
  from: string;
  to: string;
  database: string;
  rules: ProjectMoveRules;
  decisionRule: string;
  totals: Record<MoveClass, { sessions: number; notes: number }>;
  sessions: SessionMovePlan[];
}
export interface ProjectMoveOptions {
  from: string;
  to: string;
  rules: unknown;
  dbPath?: string;
}

type Row = Record<string, string | number | null>;
interface SessionContent {
  parent?: Row;
  memorySessionId: string | null;
  notes: Row[];
  summaries: Row[];
  prompts: Row[];
  ambiguousPrompts?: boolean;
}

function object(value: unknown, allowed: string[], name: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} must be an object`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new Error(`Unknown ${name} field: ${key}`);
  }
  return value as Record<string, unknown>;
}

function evidenceRules(value: unknown, name: string): MoveEvidenceRules {
  const raw = object(value ?? {}, ['paths', 'keys', 'words'], name);
  const result: MoveEvidenceRules = { paths: [], keys: [], words: [] };
  for (const key of ['paths', 'keys', 'words'] as const) {
    const items = raw[key] ?? [];
    if (!Array.isArray(items) || items.some(v => typeof v !== 'string' || !v.trim())) {
      throw new Error(`${name}.${key} must be an array of nonempty strings`);
    }
    const seen = new Set<string>();
    for (const item of items as string[]) {
      const normalized = key === 'keys' ? item.toUpperCase() : key === 'paths' ? item.replaceAll('\\', '/') : item;
      if (key === 'keys' && !/^[A-Z][A-Z0-9_]*$/.test(normalized)) throw new Error(`Invalid ticket prefix: ${item}`);
      if (key === 'paths' && /[\[\]{}]/.test(normalized)) throw new Error(`Unsupported path glob: ${item}; use *, ** or ?`);
      const identity = key === 'words' ? normalized.toLowerCase() : normalized;
      if (!seen.has(identity)) result[key].push(normalized);
      seen.add(identity);
    }
  }
  return result;
}

export function projectMoveRules(value: unknown): ProjectMoveRules {
  const raw = object(value, ['target', 'source', 'minScore', 'minShare'], 'rules');
  const minScore = raw.minScore ?? 3;
  const minShare = raw.minShare ?? 0.9;
  if (typeof minScore !== 'number' || !Number.isSafeInteger(minScore) || minScore < 1) {
    throw new Error('minScore must be a positive integer');
  }
  if (typeof minShare !== 'number' || !Number.isFinite(minShare) || minShare <= 0.5 || minShare > 1) {
    throw new Error('minShare must be greater than 0.5 and at most 1');
  }
  const target = evidenceRules(raw.target, 'target');
  if (!target.paths.length && !target.keys.length && !target.words.length) {
    throw new Error('Supply target evidence with --rules or --target-path, --target-key, --target-word');
  }
  return { target, source: evidenceRules(raw.source, 'source'), minScore, minShare };
}

function validateProjects(from: string, to: string): void {
  if (!from?.trim() || !to?.trim()) throw new Error('plan-move requires --from <project> and --to <project>');
  if (from === to) throw new Error('plan-move requires different source and target projects');
}

export function parseProjectMoveArgs(args: string[]): ProjectMoveOptions & { json: boolean; rules: ProjectMoveRules } {
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: {
    from: { type: 'string' }, to: { type: 'string' }, rules: { type: 'string' },
    'min-score': { type: 'string' }, 'min-share': { type: 'string' }, json: { type: 'boolean' },
    'target-path': { type: 'string', multiple: true }, 'source-path': { type: 'string', multiple: true },
    'target-key': { type: 'string', multiple: true }, 'source-key': { type: 'string', multiple: true },
    'target-word': { type: 'string', multiple: true }, 'source-word': { type: 'string', multiple: true },
  } });
  const from = values.from ?? '';
  const to = values.to ?? '';
  validateProjects(from, to);
  const file = values.rules ? JSON.parse(readFileSync(values.rules, 'utf8').replace(/^\uFEFF/, '')) : {};
  const raw = object(file, ['target', 'source', 'minScore', 'minShare'], 'rules');
  const sides = {} as Record<'target' | 'source', MoveEvidenceRules>;
  for (const side of ['target', 'source'] as const) {
    const rules = evidenceRules(raw[side], side);
    sides[side] = {
      paths: [...rules.paths, ...(values[`${side}-path`] ?? [])],
      keys: [...rules.keys, ...(values[`${side}-key`] ?? [])],
      words: [...rules.words, ...(values[`${side}-word`] ?? [])],
    };
  }
  return { from, to, json: values.json ?? false, rules: projectMoveRules({ ...raw, ...sides,
    minScore: values['min-score'] === undefined ? raw.minScore : Number(values['min-score']),
    minShare: values['min-share'] === undefined ? raw.minShare : Number(values['min-share']),
  }) };
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function pathPattern(glob: string): RegExp {
  let pattern = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { pattern += '(?:.*/)?'; i++; }
      else pattern += '.*';
    } else if (char === '*') pattern += '[^/]*';
    else if (char === '?') pattern += '[^/]';
    else pattern += escapeRegex(char);
  }
  return new RegExp(`(?:^|/)${pattern.replace(/\/$/, '')}(?:/|$)`);
}

function score(texts: string[], paths: string[], rules: MoveEvidenceRules): MoveEvidence[] {
  const evidence = new Map<string, MoveEvidence>();
  const add = (kind: MoveEvidence['kind'], rule: string, value: string) => {
    evidence.set(`${kind}\0${rule}\0${value}`, { kind, rule, value });
  };
  for (const glob of rules.paths) {
    const pattern = pathPattern(glob);
    for (const path of paths) if (pattern.test(path)) add('path', glob, path);
  }
  for (const prefix of rules.keys) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegex(prefix)}-\\d+(?![\\p{L}\\p{N}_-])`, 'giu');
    for (const text of texts) for (const match of text.matchAll(pattern)) add('key', prefix, match[0].toUpperCase());
  }
  for (const word of rules.words) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRegex(word)}(?![\\p{L}\\p{N}_-])`, 'iu');
    if (texts.some(text => pattern.test(text))) add('word', word, word);
  }
  return [...evidence.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.rule.localeCompare(b.rule) || a.value.localeCompare(b.value));
}

const NOTE_FIELDS = ['text', 'title', 'subtitle', 'facts', 'narrative', 'concepts', 'files_read', 'files_modified'];
const SUMMARY_FIELDS = ['request', 'investigated', 'learned', 'completed', 'next_steps', 'notes', 'files_read', 'files_edited'];
function contentEvidence(content: SessionContent): { texts: string[]; paths: string[] } {
  const texts: string[] = [];
  const paths = new Set<string>();
  const add = (value: unknown, fileList = false) => {
    if (typeof value !== 'string' || !value) return;
    texts.push(value);
    if (fileList) {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
          for (const path of parsed) if (typeof path === 'string') paths.add(path.replaceAll('\\', '/'));
          return;
        }
      } catch { /* Older stores may contain plain paths instead of JSON lists. */ }
    }
    for (const match of value.matchAll(/[^\s"'`<>()\[\]{},;]*[/\\][^\s"'`<>()\[\]{},;]+/g)) {
      paths.add(match[0].replaceAll('\\', '/').replace(/[.:!?]+$/, ''));
    }
  };
  add(content.parent?.user_prompt);
  for (const row of content.notes) for (const field of NOTE_FIELDS) add(row[field], field.startsWith('files_'));
  for (const row of content.summaries) for (const field of SUMMARY_FIELDS) add(row[field], field.startsWith('files_'));
  for (const row of content.prompts) add(row.prompt_text);
  return { texts, paths: [...paths] };
}

// Each query uses the same read transaction and exact project spelling. No migration,
// connection helper with a writable fallback, or runtime service belongs in this path.
function readSessions(db: Database, from: string): SessionContent[] {
  const scope = `WITH memory_ids AS (
    SELECT memory_session_id FROM sdk_sessions WHERE project COLLATE BINARY = $from
    UNION SELECT memory_session_id FROM observations WHERE project COLLATE BINARY = $from
    UNION SELECT memory_session_id FROM session_summaries WHERE project COLLATE BINARY = $from
  ), parents AS (
    SELECT * FROM sdk_sessions WHERE project COLLATE BINARY = $from OR memory_session_id IN (SELECT memory_session_id FROM memory_ids)
  )`;
  const query = (sql: string) => db.query(`${scope} ${sql}`).all({ $from: from }) as Row[];
  const ambiguousContentIds = new Set(query(`SELECT content_session_id FROM sdk_sessions
    WHERE content_session_id IN (SELECT content_session_id FROM parents)
    GROUP BY content_session_id HAVING COUNT(*) > 1`).map(row => String(row.content_session_id)));
  const groups = new Map<string, SessionContent>();
  const byDbId = new Map<number, SessionContent>();
  const byContentId = new Map<string, SessionContent[]>();
  for (const parent of query('SELECT * FROM parents ORDER BY id')) {
    const memorySessionId = parent.memory_session_id as string | null;
    const group: SessionContent = { parent, memorySessionId, notes: [], summaries: [], prompts: [] };
    groups.set(memorySessionId === null ? `db:${parent.id}` : `memory:${memorySessionId}`, group);
    byDbId.set(Number(parent.id), group);
    const id = String(parent.content_session_id);
    byContentId.set(id, [...(byContentId.get(id) ?? []), group]);
  }
  for (const [table, field] of [['observations', 'notes'], ['session_summaries', 'summaries']] as const) {
    for (const row of query(`SELECT * FROM ${table} WHERE memory_session_id IN (SELECT memory_session_id FROM memory_ids) ORDER BY id`)) {
      const memorySessionId = String(row.memory_session_id);
      const key = `memory:${memorySessionId}`;
      if (!groups.has(key)) groups.set(key, { memorySessionId, notes: [], summaries: [], prompts: [] });
      groups.get(key)![field].push(row);
    }
  }
  for (const row of query(`SELECT * FROM user_prompts WHERE session_db_id IN (SELECT id FROM parents)
    OR (session_db_id IS NULL AND content_session_id IN (SELECT content_session_id FROM parents)) ORDER BY id`)) {
    const parents = row.session_db_id === null ? byContentId.get(String(row.content_session_id)) ?? []
      : [byDbId.get(Number(row.session_db_id))].filter((v): v is SessionContent => !!v);
    for (const group of parents) {
      group.prompts.push(row);
      if (row.session_db_id === null && ambiguousContentIds.has(String(row.content_session_id))) group.ambiguousPrompts = true;
    }
  }
  return [...groups.values()];
}

function classify(content: SessionContent, from: string, rules: ProjectMoveRules): SessionMovePlan {
  const { texts, paths } = contentEvidence(content);
  const targetEvidence = score(texts, paths, rules.target);
  const sourceEvidence = score(texts, paths, rules.source);
  const targetScore = targetEvidence.length;
  const sourceScore = sourceEvidence.length;
  const targetShare = targetScore + sourceScore ? targetScore / (targetScore + sourceScore) : null;
  const foreignScope = !content.parent || content.parent.project !== from || content.ambiguousPrompts
    || [...content.notes, ...content.summaries].some(row => row.project !== from || row.merged_into_project != null);
  let classification: MoveClass = 'undecided';
  let reason = 'thin evidence or insufficient share';
  if (!content.memorySessionId?.trim()) reason = 'missing registered memory session identity; review after registration';
  else if (foreignScope) reason = 'scope requires review: missing/foreign parent, foreign or merged content, or ambiguous prompts';
  else if (targetScore >= rules.minScore && targetShare! >= rules.minShare) { classification = 'move'; reason = 'target evidence reaches the share'; }
  else if (sourceScore >= rules.minScore && 1 - targetShare! >= rules.minShare) { classification = 'stay'; reason = 'source evidence reaches the share'; }
  else if (targetScore >= rules.minScore && sourceScore >= rules.minScore) reason = 'mixed evidence';
  const dates = [content.parent, ...content.notes, ...content.summaries, ...content.prompts]
    .flatMap(row => row ? [row.started_at, row.completed_at, row.created_at] : [])
    .filter((value): value is string => typeof value === 'string')
    .map(value => Date.parse(value)).filter(Number.isFinite);
  const earliest = dates.reduce((min, date) => Math.min(min, date), Infinity);
  const latest = dates.reduce((max, date) => Math.max(max, date), -Infinity);
  return {
    sessionId: content.memorySessionId ?? String(content.parent!.content_session_id),
    sessionDbId: content.parent ? Number(content.parent.id) : null,
    contentSessionId: content.parent ? String(content.parent.content_session_id) : null,
    memorySessionId: content.memorySessionId,
    dateRange: { from: dates.length ? new Date(earliest).toISOString() : null,
      to: dates.length ? new Date(latest).toISOString() : null },
    noteCount: content.notes.length, summaryCount: content.summaries.length, promptCount: content.prompts.length,
    targetScore, sourceScore, targetShare, targetEvidence, sourceEvidence, classification, reason,
  };
}

export function planProjectMove(options: ProjectMoveOptions): ProjectMovePlan {
  validateProjects(options.from, options.to);
  const rules = projectMoveRules(options.rules);
  const dbPath = options.dbPath ?? join(resolveDataDirFrom(), 'memindex.db');
  const db = new Database(dbPath, { readonly: true, create: false });
  let sessions: SessionMovePlan[];
  try {
    sessions = db.transaction(() => readSessions(db, options.from).map(session => classify(session, options.from, rules)))();
  } finally { db.close(); }
  const totals: ProjectMovePlan['totals'] = { move: { sessions: 0, notes: 0 }, stay: { sessions: 0, notes: 0 }, undecided: { sessions: 0, notes: 0 } };
  for (const session of sessions) {
    totals[session.classification].sessions++;
    totals[session.classification].notes += session.noteCount;
  }
  return { dryRun: true, from: options.from, to: options.to, database: dbPath, rules,
    decisionRule: 'One point per distinct ticket key, word rule, or path per glob per session. Move/stay needs minScore and minShare; otherwise mixed or thin evidence, or conflicting scope, is undecided.',
    totals, sessions };
}

export function formatProjectMovePlan(report: ProjectMovePlan): string {
  const lines = [`Session move plan — DRY RUN (no changes made)`, `From: ${JSON.stringify(report.from)}  To: ${JSON.stringify(report.to)}`,
    `Database: ${JSON.stringify(report.database)}`, `Rules: ${JSON.stringify(report.rules)}`, report.decisionRule, '', 'Totals (sessions / notes):'];
  const classes: MoveClass[] = ['move', 'stay', 'undecided'];
  for (const kind of classes) lines.push(`  ${kind}: ${report.totals[kind].sessions} / ${report.totals[kind].notes}`);
  const top = (items: MoveEvidence[]) => items.slice(0, 3).map(e => `${e.kind} ${JSON.stringify(e.value)}`).join('; ')
    + (items.length > 3 ? `; +${items.length - 3} more` : '') || '(none)';
  for (const kind of classes) {
    lines.push('', `${kind}:`);
    const selected = report.sessions.filter(session => session.classification === kind);
    if (!selected.length) lines.push('  (none)');
    for (const session of selected) {
      lines.push(`  ${JSON.stringify(session.sessionId)} | ${session.dateRange.from ?? '?'} .. ${session.dateRange.to ?? '?'} | ${session.noteCount} notes, ${session.summaryCount} summaries, ${session.promptCount} prompts`,
        `    target ${session.targetScore}: ${top(session.targetEvidence)}`,
        `    source ${session.sourceScore}: ${top(session.sourceEvidence)} | ${session.reason}`);
    }
  }
  return lines.join('\n');
}
