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

// A heading or a bold-only line is a sentence of its own; without this it runs into the next line.
const HEADING_LINE = /^\s*(?:\\?#)+\s+\S|^\s*\*\*[^*\n]+\*\*\s*$/;

export function endHeadings(text: string): string {
  return text.split('\n').map(line => (HEADING_LINE.test(line) && !/[.!?:]\**\s*$/.test(line) ? `${line.trimEnd()}.` : line)).join('\n');
}

export function firstNoteSentence(text: string, maxLength = 160): string {
  const prose = endHeadings(plainNoteText(text)).replace(/[*`]/g, '').replace(/^\s*(?:\\?[>#-])+\s*/gm, '').replace(/\s+/g, ' ').trim();
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(prose)?.[1] ?? prose;
  return sentence.length > maxLength ? `${sentence.slice(0, maxLength - 3).trimEnd()}...` : sentence;
}

/** Prefer imported prose over the safety banner, source details and author bylines. */
export function noteSubtitle(text: string): string {
  const imported = /^\[Imported from (?:Jira ticket|a GitHub review thread)/.test(text);
  if (!imported) return firstNoteSentence(text) || text.replace(/\s+/g, ' ').slice(0, 160);
  const lines = text.split('\n');
  const start = lines.findIndex(line => /^>\s*\S/.test(line));
  const title = lines.find(line => line.trim() && !line.startsWith('[Imported from')) ?? text;
  if (start < 0) return firstNoteSentence(title);
  // The first quoted block is the ticket body or the opening review comment.
  const block: string[] = [];
  for (const line of lines.slice(start)) {
    if (!line.startsWith('>')) break;
    const body = line.replace(/^>\s?/, '');
    if (body.trim() && !/^\((?:none|empty)\)$/.test(body.trim())) block.push(body);
  }
  // Section labels ("## User Story") and a one-line point the title already shows are skipped when real
  // prose follows them in the same block, so the preview adds something instead of repeating the title.
  const inTitle = (line: string) => {
    const point = firstNoteSentence(line).replace(/[.!?]+$/, '');
    return point.length > 0 && title.includes(point);
  };
  const prose = block.filter(line => !HEADING_LINE.test(plainNoteText(line)) && !inTitle(line));
  return firstNoteSentence(prose.join('\n') || block.join('\n') || title);
}
