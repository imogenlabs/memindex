const ASTRAL_FALLBACKS: Record<string, string> = {
  '🔴': '●',
  '🟣': '◆',
  '🔄': '↻',
  '🔵': '○',
  '🚨': '⚠',
  '🔐': '⚷',
  '🤫': '⊘',
  '🛠': '⚒',
  '🔍': '⌕',
  '🎯': '◎',
  '💬': '”',
  '🧠': '◈',
};

const FALLBACK_BULLET = '•';

export function toBmpSafe(input: string): string {
  if (!input) return input;
  let out = '';
  for (const ch of input) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xd800 && cp <= 0xdfff) {
      continue;
    }
    if (cp <= 0xffff) {
      out += ch;
      continue;
    }
    out += ASTRAL_FALLBACKS[ch] ?? FALLBACK_BULLET;
  }
  return out;
}
