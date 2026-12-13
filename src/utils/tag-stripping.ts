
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

export function logSafeToolSummary(toolName: string, toolInput: unknown): string {
  // Strip private spans without running custom redaction first. Run mandatory
  // built-in redaction on the joined text (covering secrets split across a
  // removed span) and on tokens bordering each removed span (preserving word
  // boundaries), then apply redactForLog so custom patterns run last.
  const formatted = logger.formatTool(toolName, toolInput);
  const joined = stripBalancedMemoryTags(formatted).text;
  const withSentinel = stripBalancedMemoryTags(formatted, { replacement: '\0' }).text;
  let builtins = redactSensitive(joined, LOG_BUILTINS_ONLY).redacted;
  if (withSentinel !== joined) {
    const parts = withSentinel.split('\0');
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        const leading = parts[i].match(/^\S+/)?.[0];
        if (leading) {
          const masked = redactSensitive(`\0${leading}`, LOG_BUILTINS_ONLY).redacted.slice(1);
          if (masked !== leading && builtins.includes(leading)) {
            builtins = builtins.replace(leading, masked);
          }
        }
      }
      if (i < parts.length - 1) {
        const trailing = parts[i].match(/\S+$/)?.[0];
        if (trailing) {
          const masked = redactSensitive(`${trailing}\0`, LOG_BUILTINS_ONLY).redacted.slice(0, -1);
          if (masked !== trailing && builtins.includes(trailing)) {
            builtins = builtins.replace(trailing, masked);
          }
        }
      }
    }
  }
  const redacted = redactForLog(builtins);
  return stripTags(redacted, { redact: false }).stripped;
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
