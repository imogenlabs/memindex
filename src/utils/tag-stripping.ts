
import { logger } from './logger.js';
import { getRedactionConfig, redactForLog, redactSensitive } from './redaction.js';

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

const REDACTION_MARKER_AT_END = /<redacted type='[^']+'\/>$/;

export function logSafeToolSummary(toolName: string, toolInput: unknown): string {
  // Strip private spans without running custom redaction first. Each removed
  // span becomes a non-word sentinel, so a secret beside it keeps its word
  // boundary during mandatory built-in redaction. Where that pass masked the
  // text just before a removed span, the start of the text after it may be
  // the rest of the same secret: redact the joined text up to that token, and
  // drop the part of the token it consumes. A last built-in pass runs on the
  // joined text (a secret split across a span with neither half masked), and
  // redactForLog runs custom patterns last.
  const withSentinel = stripBalancedMemoryTags(logger.formatTool(toolName, toolInput), { replacement: '\0' }).text;
  const parts = withSentinel.split('\0');
  const segments = redactSensitive(withSentinel, LOG_BUILTINS_ONLY).redacted.split('\0');
  if (segments.length === parts.length) {
    let before = parts[0];
    let masked = REDACTION_MARKER_AT_END.test(segments[0]);
    for (let i = 1; i < parts.length; i++) {
      const tail = parts[i].match(/^\S+/)?.[0];
      let consumedAll = false;
      if (tail && masked && segments[i].startsWith(tail)) {
        const together = redactSensitive(before + tail, LOG_BUILTINS_ONLY).redacted;
        let kept = tail.length;
        while (kept > 0 && !together.endsWith(tail.slice(tail.length - kept))) kept--;
        segments[i] = segments[i].slice(tail.length - kept);
        consumedAll = segments[i] === '';
      }
      // A part that was all secret leaves the secret open for the next span.
      masked = consumedAll || REDACTION_MARKER_AT_END.test(segments[i]);
      before += parts[i];
    }
  }
  const joined = redactSensitive(segments.join(''), LOG_BUILTINS_ONLY).redacted;
  return stripTags(redactForLog(joined), { redact: false }).stripped;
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

const MAX_PROTOCOL_PAYLOAD_BYTES = 256 * 1024;

export function isInternalProtocolPayload(text: string): boolean {
  if (!text) return false;
  if (text.length > MAX_PROTOCOL_PAYLOAD_BYTES) return false;
  return PROTOCOL_ONLY_REGEX.test(text);
}

const CODEX_INTERNAL_PROMPT_OPENINGS: readonly RegExp[] = [
  /^You are a helpful assistant\. You will be presented with a user prompt, and your job is to provide a short title/,
  /^## Memory Writing Agent: Phase 2 \(Consolidation\)/,
  /^# Overview\r?\n(?:\r?\n)?Generate 0 to 3 hyperpersonalized suggestions/,
  // Codex app: suggests the next message for the empty composer (#4811).
  /^This is an app-generated request for a suggested next user message\. The user did not write this message\./,
  // Codex memories: folds rollout summaries into memory_summary.md (#4811).
  /^Consolidate the supplied rollout summaries into `memory_summary\.md`/,
];

export function isCodexInternalPrompt(text: string): boolean {
  const opening = text.trimStart();
  return CODEX_INTERNAL_PROMPT_OPENINGS.some(pattern => pattern.test(opening));
}
