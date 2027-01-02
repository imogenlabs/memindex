
import { logger } from './logger.js';
import { BUILTIN_REDACTION_PATTERNS, MAX_INPUT_CHARS, getRedactionConfig, redactForLog, redactSensitive } from './redaction.js';

import { TAG_NAMES, stripBalancedMemoryTags, type TagName } from './memory-tags.js';

const SYSTEM_REMINDER_OPEN = '<system-reminder>';
const SYSTEM_REMINDER_CLOSE = '</system-reminder>';

export function stripSystemReminders(text: string): string {
  let out = '';
  let cursor = 0;
  for (;;) {
    const start = text.indexOf(SYSTEM_REMINDER_OPEN, cursor);
    if (start === -1) break;
    const end = text.indexOf(SYSTEM_REMINDER_CLOSE, start + SYSTEM_REMINDER_OPEN.length);
    if (end === -1) break;
    out += text.slice(cursor, start);
    cursor = end + SYSTEM_REMINDER_CLOSE.length;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

const EDITOR_CONTEXT = /^\s*<(ide_opened_file|ide_selection)>[\s\S]*?<\/\1>\s*/;

/**
 * A Claude Code prompt as it was typed. In VS Code, Claude Code puts the path of
 * the open file or the selected lines in front of it, both in the
 * UserPromptSubmit `prompt` and in the transcript. Only that leading block goes:
 * one quoted later in the prompt was typed.
 */
export function stripEditorContext(prompt: string): string {
  return prompt.replace(EDITOR_CONTEXT, '');
}

const T3_CODE_OPEN = /^\s*<(t3_code(?:_orchestration)?_instructions)>/;
const T3_CODE_REQUEST = /^\s*<user_request>([\s\S]*)<\/user_request>\s*(?:<runtime_info>[\s\S]*)?$/;

/**
 * A T3 Code prompt as it was typed. For some agents (Antigravity and Grok Build
 * among them) T3 Code puts thousands of characters of its own instructions in
 * front of the message, wraps the message in `<user_request>` and can add a
 * `<runtime_info>` note after it. Both the block and the wrapper must be there:
 * a block with no wrapper was typed, which also lets a hook and the worker both
 * call this on one prompt.
 */
export function stripT3CodeInstructions(prompt: string): string {
  const open = T3_CODE_OPEN.exec(prompt);
  if (!open) return prompt;
  const close = `</${open[1]}>`;
  const end = prompt.indexOf(close, open[0].length);
  if (end === -1) return prompt;
  return T3_CODE_REQUEST.exec(prompt.slice(end + close.length))?.[1]?.trim() ?? prompt;
}

const MAX_TAG_COUNT = 100;

export function stripTags(input: string, options: { redact?: boolean } = {}): { stripped: string; counts: Record<TagName, number> } {
  const { text: stripped, counts, total } = stripBalancedMemoryTags(input);

  if (total > MAX_TAG_COUNT) {
    logger.warn('SYSTEM', 'tag count exceeds limit', undefined, {
      tagCount: total,
      maxAllowed: MAX_TAG_COUNT,
      contentLength: input.length,
    });
  }

  const redacted = options.redact === false ? stripped.trim() : redactSensitive(stripped.trim(), getRedactionConfig()).redacted;
  return { stripped: redacted, counts };
}

export function stripMemoryTags(content: string): string {
  return stripTags(content).stripped;
}

/** A turn is private only when a balanced <private> block was removed and no user text remains. */
export function stripPromptTags(prompt: string): { stripped: string; isPrivate: boolean } {
  const { stripped, counts } = stripTags(stripT3CodeInstructions(prompt));
  return { stripped, isPrivate: counts.private > 0 && stripped === '' };
}

/**
 * A tool name and its input as one log line, with no `<private>` block and no
 * secret, for the log, the viewer and a bug-report bundle. Memory tags are
 * stripped first, while their boundaries are intact (a key block can otherwise
 * swallow a closing tag and leave the private text behind); then secrets are
 * redacted, and tags are stripped once more in case redaction exposed one.
 * Every log line that carries tool input reads this one form, so a new call
 * site cannot keep the tags by running redaction alone.
 */
const LOG_BUILTINS_ONLY = { enabled: true, customPatterns: [] as { name: string; regex: string }[], logMatches: false };

// Up to this many removed spans, each one is also tried alone as a join and
// alone as a separator; beyond it only "all separators" and "all joined" run.
const MAX_SPANS_TRIED_ONE_BY_ONE = 16;

/**
 * Where built-in secret patterns match in `parts` joined, when the removed
 * spans between them are read as `separator[k]` (a non-word character) or as
 * nothing. Returns ranges in the joined text.
 */
function builtinMatchRanges(parts: string[], separator: boolean[]): Array<{ start: number; end: number; name: string }> {
  let view = '';
  const toJoined: number[] = [];
  let joinedAt = 0;
  for (let i = 0; i < parts.length; i++) {
    if (i > 0 && separator[i - 1]) { toJoined.push(joinedAt); view += '\0'; }
    for (const ch of parts[i]) { for (let u = 0; u < ch.length; u++) toJoined.push(joinedAt + u); view += ch; joinedAt += ch.length; }
  }
  toJoined.push(joinedAt);
  const ranges: Array<{ start: number; end: number; name: string }> = [];
  for (const pattern of BUILTIN_REDACTION_PATTERNS) {
    let scope = view.length;
    if (pattern.endMarker) {
      scope = 0;
      for (const m of view.matchAll(new RegExp(pattern.endMarker.source, pattern.endMarker.flags.includes('g') ? pattern.endMarker.flags : pattern.endMarker.flags + 'g'))) scope = m.index + m[0].length;
    }
    if (scope === 0) continue;
    const regex = new RegExp(pattern.regex.source, pattern.regex.flags.includes('g') ? pattern.regex.flags : pattern.regex.flags + 'g');
    for (const m of view.slice(0, scope).matchAll(regex)) {
      if (m[0].length === 0) continue;
      if (pattern.name === 'generic_token' && /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(m[0])) continue;
      if (pattern.validate && !pattern.validate(m[0], view, m.index)) continue;
      ranges.push({ start: toJoined[m.index]!, end: toJoined[m.index + m[0].length]!, name: pattern.name });
    }
  }
  return ranges;
}

export function logSafeToolSummary(toolName: string, toolInput: unknown): string {
  // Strip private spans without running custom redaction first. A secret can
  // sit beside a removed span (it needs the span read as a separator to keep
  // its word boundary) or be split across one (it needs the span read as
  // nothing), or both at once. So built-in patterns run on several readings
  // of the spans: all separators, all joined, and each span alone joined or
  // alone a separator. Every character any reading matches is masked in the
  // joined text. Built-in redaction then runs on the result as usual, and
  // redactForLog runs custom patterns last.
  const withSentinel = stripBalancedMemoryTags(logger.formatTool(toolName, toolInput), { replacement: '\0' }).text;
  const parts = withSentinel.split('\0');
  const joinedText = parts.join('');
  let masked = joinedText;
  // Text over the redaction size cap is replaced whole by redactSensitive, so the readings are skipped.
  if (parts.length > 1 && joinedText.length <= MAX_INPUT_CHARS) {
    const spans = parts.length - 1;
    const readings: boolean[][] = [Array(spans).fill(true), Array(spans).fill(false)];
    if (spans <= MAX_SPANS_TRIED_ONE_BY_ONE) {
      for (let k = 0; k < spans; k++) {
        readings.push(Array.from({ length: spans }, (_, i) => i !== k));
        readings.push(Array.from({ length: spans }, (_, i) => i === k));
      }
    }
    const ranges = readings.flatMap(reading => builtinMatchRanges(parts, reading)).sort((a, b) => a.start - b.start || b.end - a.end);
    let out = '';
    let at = 0;
    for (let r = 0; r < ranges.length;) {
      const { start, name } = ranges[r]!;
      let end = ranges[r]!.end;
      while (r < ranges.length && ranges[r]!.start <= end) { end = Math.max(end, ranges[r]!.end); r++; }
      if (start < at) { at = Math.max(at, end); continue; }
      out += joinedText.slice(at, start) + `<redacted type='${name}'/>`;
      at = end;
    }
    masked = out + joinedText.slice(at);
  }
  const builtins = redactSensitive(masked, LOG_BUILTINS_ONLY).redacted;
  return stripTags(redactForLog(builtins), { redact: false }).stripped;
}

function hasMemoryTagOpener(text: string): boolean {
  return text.includes('<') && TAG_NAMES.some(name => text.includes(`<${name}`));
}

export function stripMemoryTagsFromJsonStrings<T>(value: T, options: { redact?: boolean } = {}): T {
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      return hasMemoryTagOpener(node) && stripBalancedMemoryTags(node).total > 0 ? stripTags(node, options).stripped : node;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child)]));
    }
    return node;
  };
  return walk(value) as T;
}

const PROTOCOL_ONLY_TAGS = ['task-notification'] as const;

const PROTOCOL_ONLY_REGEX = new RegExp(
  `^\\s*<(${PROTOCOL_ONLY_TAGS.join('|')})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`,
);

// Bounds how much text PROTOCOL_ONLY_REGEX scans, so a malformed frame that
// opens a protocol tag and never closes it is refused before the regex walks
// the whole prompt. A JS regex scans UTF-16 code units, so the cap counts code
// units (`text.length`), not UTF-8 bytes: a byte cap would refuse a real
// non-ASCII frame the regex handles cheaply, and that frame would then be
// stored as a user prompt and start a session.
const MAX_PROTOCOL_PAYLOAD_CODE_UNITS = 256 * 1024;

export function isInternalProtocolPayload(text: string): boolean {
  if (!text) return false;
  if (text.length > MAX_PROTOCOL_PAYLOAD_CODE_UNITS) return false;
  return PROTOCOL_ONLY_REGEX.test(text);
}

const CODEX_INTERNAL_PROMPT_OPENINGS: readonly RegExp[] = [
  /^You are a helpful assistant\. You will be presented with a user prompt, and your job is to provide a short title/,
  /^## Memory Writing Agent: Phase 2 \(Consolidation\)/,
  /^# Overview\r?\n(?:\r?\n)?Generate 0 to 3 hyperpersonalized suggestions/,
  // Codex app: suggests the next message for the empty composer (#4811).
  /^This is an app-generated request for a suggested next user message\. The user did not write this message\./,
  // T3 Code: guesses the user's next message in a background Codex session.
  /^Predict the human user's next message in their own words, under \d+ words\./,
  // Codex memories: folds rollout summaries into memory_summary.md (#4811).
  /^Consolidate the supplied rollout summaries into `memory_summary\.md`/,
];

export function isCodexInternalPrompt(text: string): boolean {
  const opening = text.trimStart();
  return CODEX_INTERNAL_PROMPT_OPENINGS.some(pattern => pattern.test(opening));
}
