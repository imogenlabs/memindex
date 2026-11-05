/**
 * Turns an Atlassian Document Format value (what Jira Cloud API v3 returns for
 * descriptions and comments) into plain text. A plain string passes through,
 * so older v2-style fields work too. Unknown node types keep their children.
 */
export interface AdfNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function children(node: AdfNode, separator = ''): string {
  return (node.content ?? []).map(render).join(separator);
}

function blocks(node: AdfNode): string {
  return (node.content ?? []).map(render).filter(part => part.trim() !== '').join('\n');
}

function indent(body: string): string {
  return body.split('\n').map((line, index) => (index === 0 ? line : `  ${line}`)).join('\n');
}

function list(node: AdfNode, marker: (index: number) => string): string {
  return (node.content ?? []).map((item, index) => `${marker(index)}${indent(render(item).trim())}`).join('\n');
}

function render(node: AdfNode): string {
  switch (node.type) {
    case 'text':
      return text(node.text);
    case 'hardBreak':
      return '\n';
    case 'rule':
      return '---';
    case 'mention':
      return text(node.attrs?.text) || '@someone';
    case 'emoji':
      return text(node.attrs?.text) || text(node.attrs?.shortName);
    case 'status':
      return `[${text(node.attrs?.text)}]`;
    case 'date': {
      const stamp = Number(node.attrs?.timestamp);
      return Number.isFinite(stamp) ? new Date(stamp).toISOString().slice(0, 10) : '';
    }
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      // A linked ticket has no text child; the link is all there is.
      return text(node.attrs?.url);
    case 'media':
    case 'mediaInline':
      return `[attachment: ${text(node.attrs?.alt) || text(node.attrs?.fileName) || text(node.attrs?.id) || 'file'}]`;
    case 'bulletList':
      return list(node, () => '- ');
    case 'orderedList': {
      const start = Number(node.attrs?.order);
      const first = Number.isInteger(start) ? start : 1;
      return list(node, index => `${first + index}. `);
    }
    case 'taskList':
      return (node.content ?? []).map(render).join('\n');
    case 'taskItem':
      return `[${node.attrs?.state === 'DONE' ? 'x' : ' '}] ${children(node)}`;
    case 'decisionItem':
      return `Decision: ${children(node)}`;
    case 'blockquote':
      return blocks(node).split('\n').map(line => `> ${line}`).join('\n');
    case 'codeBlock':
      return children(node);
    case 'table':
      return (node.content ?? []).map(render).join('\n');
    case 'tableRow':
      return (node.content ?? []).map(cell => render(cell).replace(/\s*\n\s*/g, ' ').trim()).join(' | ');
    case 'expand':
    case 'nestedExpand': {
      const title = text(node.attrs?.title);
      return [title, blocks(node)].filter(Boolean).join('\n');
    }
    case 'paragraph':
    case 'heading':
    case 'taskItemContent':
      return children(node);
    case 'listItem':
    case 'tableCell':
    case 'tableHeader':
    case 'panel':
    case 'decisionList':
    case 'mediaSingle':
    case 'mediaGroup':
    case 'doc':
      return blocks(node);
    default:
      return children(node);
  }
}

export function adfToText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  return render(value as AdfNode).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
