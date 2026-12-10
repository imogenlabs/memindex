
import { logger } from './logger.js';
import { getRedactionConfig, redactSensitive } from './redaction.js';

const TAG_NAMES = [
  'private',
  'memindex-context',
  'agent-mem-context',
  'system_instruction',
  'system-instruction',
  'persisted-output',
  'system-reminder',
] as const;
type TagName = (typeof TAG_NAMES)[number];

const MEMORY_TAG_NAMES = new Set<string>(TAG_NAMES);

const OPEN_TAG_NAME_RE = /<([A-Za-z_][A-Za-z0-9_-]*)/y;
const CLOSE_TAG_RE = /<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;

function stripBalancedMemoryTags(input: string): {
  text: string;
  counts: Record<TagName, number>;
  total: number;
} {
  const counts: Record<TagName, number> = Object.fromEntries(
    TAG_NAMES.map(name => [name, 0])
  ) as Record<TagName, number>;

  if (!input.includes('<')) {
    return { text: input, counts, total: 0 };
  }

  const len = input.length;
  let nextGt = -1;

  const opens = new Map<TagName, { items: Array<{ start: number; attrEnd: number }>; head: number }>();
  const removed: Array<[number, number]> = [];
  let total = 0;
  let i = 0;

  while (i < len) {
    if (input.charCodeAt(i) !== 0x3c ) {
      i += 1;
      continue;
    }

    CLOSE_TAG_RE.lastIndex = i;
    const close = CLOSE_TAG_RE.exec(input);
    if (close) {
      const name = close[1] as TagName;
      const entry = opens.get(name);
      const open = entry && entry.head < entry.items.length ? entry.items[entry.head] : undefined;
      if (open && i >= open.attrEnd) {
        entry!.head += 1;
        removed.push([open.start, i + close[0].length]);
        counts[name] += 1;
        total += 1;
      }
      i += close[0].length;
      continue;
    }

    OPEN_TAG_NAME_RE.lastIndex = i;
    const open = OPEN_TAG_NAME_RE.exec(input);
    if (open && MEMORY_TAG_NAMES.has(open[1])) {
      const name = open[1] as TagName;
      const nameEnd = i + open[0].length;
      if (nameEnd > nextGt) {
        const delimiter = input.indexOf('>', nameEnd);
        nextGt = delimiter === -1 ? len : delimiter;
      }
      const item = { start: i, attrEnd: nextGt };
      const entry = opens.get(name);
      if (entry) {
        entry.items.push(item);
      } else {
        opens.set(name, { items: [item], head: 0 });
      }
      i = nameEnd;
      continue;
    }
    i += 1;
  }

  removed.sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [start, end] of removed) {
    if (start > cursor) out += input.slice(cursor, start);
    if (end > cursor) cursor = end;
  }
  out += input.slice(cursor);
  return { text: out, counts, total };
}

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
