export class HermesConfigShapeError extends Error {}

const TOP_LEVEL_KEY = /^([A-Za-z_][\w-]*):(.*)$/;

interface Block {
  header: number;
  end: number;
  childIndent: number;
}

function splitLines(text: string): { lines: string[]; eol: string; bom: string } {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.slice(bom.length).split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return { lines, eol, bom };
}

function joinLines(lines: string[], eol: string, bom: string): string {
  return lines.length === 0 ? bom : bom + lines.join(eol) + eol;
}

function stripComment(value: string): string {
  const match = /(^|\s)#/.exec(value);
  return (match ? value.slice(0, match.index) : value).trim();
}

function isContent(line: string): boolean {
  const trimmed = line.trim();
  return trimmed !== '' && !trimmed.startsWith('#');
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function findBlock(lines: string[], key: string): Block | null {
  const firstContent = lines.find(line => isContent(line) && !/^(---(\s|$)|%)/.test(line));
  if (firstContent !== undefined && indentOf(firstContent) > 0) {
    throw new HermesConfigShapeError('the top level of config.yaml is indented; MemIndex edits only unindented root keys');
  }
  if (lines.some(line => line.startsWith(`"${key}"`) || line.startsWith(`'${key}'`))) {
    throw new HermesConfigShapeError(`"${key}" is written as a quoted key; MemIndex edits only plain keys`);
  }
  const header = lines.findIndex(line => TOP_LEVEL_KEY.exec(line)?.[1] === key);
  if (header === -1) return null;
  const inline = stripComment(TOP_LEVEL_KEY.exec(lines[header])![2]);
  if (inline !== '' && inline !== '{}' && inline !== 'null' && inline !== '~') {
    throw new HermesConfigShapeError(`"${key}:" holds an inline value (${inline}); MemIndex edits only block-style YAML`);
  }
  let end = header + 1;
  while (end < lines.length && !(isContent(lines[end]) && indentOf(lines[end]) === 0)) end++;
  while (end > header + 1 && !isContent(lines[end - 1])) end--;
  const firstChild = lines.slice(header + 1, end).find(isContent);
  if (firstChild?.startsWith('\t')) throw new HermesConfigShapeError(`"${key}:" is indented with tabs`);
  return { header, end, childIndent: firstChild ? indentOf(firstChild) : 2 };
}

function childLine(lines: string[], block: Block, child: string): number {
  for (let index = block.header + 1; index < block.end; index++) {
    const line = lines[index];
    if (!isContent(line) || indentOf(line) !== block.childIndent) continue;
    const rest = line.slice(block.childIndent);
    if (rest.startsWith(child + ':') || rest.startsWith(`"${child}":`) || rest.startsWith(`'${child}':`)) return index;
  }
  return -1;
}

function childEnd(lines: string[], block: Block, start: number): number {
  let end = start + 1;
  while (end < block.end && !(isContent(lines[end]) && indentOf(lines[end]) <= block.childIndent)) end++;
  while (end > start + 1 && !isContent(lines[end - 1])) end--;
  return end;
}

function scalar(line: string): string {
  const value = stripComment(line.slice(line.indexOf(':') + 1));
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function hasChildren(lines: string[], block: Block): boolean {
  return lines.slice(block.header + 1, block.end).some(isContent);
}

function openBlock(lines: string[], key: string): Block {
  const existing = findBlock(lines, key);
  if (existing) {
    lines[existing.header] = lines[existing.header].replace(
      /^([^:]+:[ \t]*)(?:\{\}|null|~)(?=[ \t]*(?:#|$))/, '$1');
    return existing;
  }
  const documentEnd = lines.findIndex(line => /^\.\.\.(?:\s+#.*)?\s*$/.test(line));
  if (documentEnd !== -1) {
    lines.splice(documentEnd, 0, key + ':');
    return { header: documentEnd, end: documentEnd + 1, childIndent: 2 };
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  lines.push(key + ':');
  return { header: lines.length - 1, end: lines.length, childIndent: 2 };
}

export interface ProviderReceipt {
  memoryHeader: string | null;
  providerLine: string | null;
}

export function readMemoryProvider(text: string): string | null {
  const { lines } = splitLines(text);
  const block = findBlock(lines, 'memory');
  if (!block) return null;
  const index = childLine(lines, block, 'provider');
  return index === -1 ? null : scalar(lines[index]);
}

export function selectMemoryProvider(text: string, provider: string): { text: string; receipt: ProviderReceipt } {
  const { lines, eol, bom } = splitLines(text);
  const before = findBlock(lines, 'memory');
  const memoryHeader = before ? lines[before.header] : null;
  const block = openBlock(lines, 'memory');
  const index = childLine(lines, block, 'provider');
  const line = ' '.repeat(block.childIndent) + 'provider: ' + provider;
  let providerLine: string | null = null;
  if (index === -1) {
    lines.splice(block.header + 1, 0, line);
  } else {
    providerLine = lines[index];
    lines[index] = line;
  }
  return { text: joinLines(lines, eol, bom), receipt: { memoryHeader, providerLine } };
}

export function restoreMemoryProvider(text: string, provider: string, receipt: ProviderReceipt): string {
  const { lines, eol, bom } = splitLines(text);
  const block = findBlock(lines, 'memory');
  if (!block) return text;
  const index = childLine(lines, block, 'provider');
  if (index === -1 || scalar(lines[index]) !== provider) return text;
  if (receipt.providerLine !== null) {
    lines[index] = receipt.providerLine;
    return joinLines(lines, eol, bom);
  }
  lines.splice(index, 1);
  const after = findBlock(lines, 'memory')!;
  if (!hasChildren(lines, after)) {
    if (receipt.memoryHeader === null) lines.splice(after.header, after.end - after.header);
    else lines[after.header] = receipt.memoryHeader;
  }
  return joinLines(lines, eol, bom);
}

export interface McpServerEntry {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface McpReceipt {
  mcpHeader: string | null;
}

export function hasMcpServer(text: string, name: string): boolean {
  const { lines } = splitLines(text);
  const block = findBlock(lines, 'mcp_servers');
  return block !== null && childLine(lines, block, name) !== -1;
}

function entryLines(name: string, entry: McpServerEntry, indent: number): string[] {
  const pad = ' '.repeat(indent);
  const inner = ' '.repeat(indent + 2);
  const lines = [pad + name + ':', inner + 'command: ' + JSON.stringify(entry.command), inner + 'args:'];
  for (const arg of entry.args) lines.push(inner + '  - ' + JSON.stringify(arg));
  if (entry.env && Object.keys(entry.env).length > 0) {
    lines.push(inner + 'env:');
    for (const [key, value] of Object.entries(entry.env)) lines.push(inner + '  ' + key + ': ' + JSON.stringify(value));
  }
  lines.push(inner + 'enabled: true');
  return lines;
}

export function putMcpServer(text: string, name: string, entry: McpServerEntry): { text: string; receipt: McpReceipt } {
  const { lines, eol, bom } = splitLines(text);
  const before = findBlock(lines, 'mcp_servers');
  const mcpHeader = before ? lines[before.header] : null;
  const block = openBlock(lines, 'mcp_servers');
  const index = childLine(lines, block, name);
  const replacement = entryLines(name, entry, block.childIndent);
  if (index === -1) lines.splice(block.header + 1, 0, ...replacement);
  else lines.splice(index, childEnd(lines, block, index) - index, ...replacement);
  return { text: joinLines(lines, eol, bom), receipt: { mcpHeader } };
}

export function removeMcpServer(text: string, name: string, receipt: McpReceipt): string {
  const { lines, eol, bom } = splitLines(text);
  const block = findBlock(lines, 'mcp_servers');
  if (!block) return text;
  const index = childLine(lines, block, name);
  if (index === -1) return text;
  lines.splice(index, childEnd(lines, block, index) - index);
  const after = findBlock(lines, 'mcp_servers')!;
  if (!hasChildren(lines, after)) {
    if (receipt.mcpHeader === null) lines.splice(after.header, after.end - after.header);
    else lines[after.header] = receipt.mcpHeader;
  }
  return joinLines(lines, eol, bom);
}
