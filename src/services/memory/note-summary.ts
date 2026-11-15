/** Plain text for note previews; image labels and markup are not useful summaries. */
export function plainNoteText(text: string): string {
  return text
    .replace(/&(?:lt|gt|amp|quot|apos|nbsp);|&#(?:x[\da-f]+|\d+);/gi, entity => {
      const named: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' };
      const code = entity.startsWith('&#') ? Number.parseInt(entity.slice(entity[2].toLowerCase() === 'x' ? 3 : 2, -1), entity[2].toLowerCase() === 'x' ? 16 : 10) : undefined;
      return code !== undefined && code <= 0x10ffff ? String.fromCodePoint(code) : named[entity.toLowerCase()] ?? entity;
    })
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/?(?:p|div|br|li|h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/!\[[^\]]*\]\((?:[^()\n]|\([^()\n]*\))*\)|!\[[^\]]*\]\[[^\]]*\]/g, '')
    .replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, '')
    .replace(/\[([^\]]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1');
}

export function firstNoteSentence(text: string, maxLength = 160): string {
  const prose = plainNoteText(text).replace(/[*`]/g, '').replace(/^\s*[>#-]+\s*/gm, '').replace(/\s+/g, ' ').trim();
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(prose)?.[1] ?? prose;
  return sentence.length > maxLength ? `${sentence.slice(0, maxLength - 3).trimEnd()}...` : sentence;
}

/** Prefer imported prose over the safety banner, source details and author bylines. */
export function noteSubtitle(text: string): string {
  const imported = /^\[Imported from (?:Jira ticket|a GitHub review thread)/.test(text);
  if (!imported) return firstNoteSentence(text) || text.replace(/\s+/g, ' ').slice(0, 160);
  const quoted = text.split('\n').filter(line => /^>\s*\S/.test(line)).map(line => line.replace(/^>\s*/, '')).filter(line => !/^\((?:none|empty)\)$/.test(line));
  const title = text.split('\n').find(line => line.trim() && !line.startsWith('[Imported from')) ?? text;
  return firstNoteSentence(quoted.join('\n') || title);
}
