// Pure tag scanner shared by hooks and hosted integrations. No worker configuration.
export const TAG_NAMES = [
  'private',
  'memindex-context',
  'agent-mem-context',
  'system_instruction',
  'system-instruction',
  'persisted-output',
  'system-reminder',
] as const;
export type TagName = (typeof TAG_NAMES)[number];

const MEMORY_TAG_NAMES = new Set<string>(TAG_NAMES);

const OPEN_TAG_NAME_RE = /<([A-Za-z_][A-Za-z0-9_-]*)/y;
const CLOSE_TAG_RE = /<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;

export function stripBalancedMemoryTags(
  input: string,
  options: { escaped?: boolean; failClosed?: boolean; anyCase?: boolean; replacement?: string } = {},
): {
  text: string;
  counts: Record<TagName, number>;
  total: number;
} {
  // Decode only privacy-tag delimiters; preserve ordinary escaped text outside them.
  if (options.escaped) input = input.replace(/&lt;(\/?private\b.*?)&gt;/gis, (_, tag: string) => `<${tag}>`);
  // Hooks match tag names exactly; hosted integrations opt into any letter case.
  const tagName = (raw: string) => (options.anyCase ? raw.toLowerCase() : raw);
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
      const name = tagName(close[1]) as TagName;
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
    if (open && MEMORY_TAG_NAMES.has(tagName(open[1]))) {
      const name = tagName(open[1]) as TagName;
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

  if (options.failClosed) {
    const privateOpens = opens.get('private');
    for (const open of privateOpens?.items.slice(privateOpens.head) ?? []) {
      removed.push([open.start, len]);
      counts.private += 1;
      total += 1;
    }
  }
  removed.sort((a, b) => a[0] - b[0]);
  const replacement = options.replacement ?? '';
  let out = '';
  let cursor = 0;
  for (const [start, end] of removed) {
    if (start > cursor) out += input.slice(cursor, start);
    if (end > cursor) {
      if (replacement) out += replacement;
      cursor = end;
    }
  }
  out += input.slice(cursor);
  return { text: out, counts, total };
}
