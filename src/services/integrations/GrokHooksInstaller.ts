import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import { quote } from 'shell-quote';
import { getBunAbsolutePath, getMcpServerAbsolutePath, getNodeAbsolutePath, getWorkerServiceAbsolutePath, PLUGIN_NOT_INSTALLED_HINT } from './install-paths.js';

export const GROK_MCP_BEGIN = '# >>> memindex grok MCP >>>';
export const GROK_MCP_END = '# <<< memindex grok MCP <<<';
const OWNER = 'memindex-grok-build';
const events: Record<string, string> = {
  SessionStart: 'context', UserPromptSubmit: 'session-init', PostToolUse: 'observation',
  PostToolUseFailure: 'observation', Stop: 'summarize', PreCompact: 'summarize', SessionEnd: 'session-end',
};
interface HookGroup { matcher?: string; hooks: Array<{ type: 'command'; command: string; timeout: number }> }
interface GrokHooks { memindexManaged: string; hooks: Record<string, HookGroup[]> }

function grokHome(): string {
  return resolve(process.env.GROK_HOME || join(homedir(), '.grok'));
}

export function buildGrokHooksConfig(bun: string, worker: string): GrokHooks {
  const command = (event: string) => process.platform === 'win32'
    ? `"${bun}" "${worker}" hook grok ${event}`
    : quote([bun, worker, 'hook', 'grok', event]);
  return { memindexManaged: OWNER, hooks: Object.fromEntries(Object.entries(events).map(([event, internal]) =>
    [event, [{ hooks: [{ type: 'command', command: command(internal), timeout: 120 }] }]])) };
}

// Only structural lines count: examples and marker text inside TOML multiline
// strings are user content, never an invitation to replace or remove them.
function structuralLines(content: string): Array<{ text: string; start: number; end: number }> {
  let multiline: string | null = null;
  let offset = 0;
  return content.split(/(?<=\n)/).map(line => {
    const start = offset;
    offset += line.length;
    const text = multiline === null ? line.trim() : '';
    let quoted: string | null = null;
    for (let i = 0; i < line.length; i++) {
      if (multiline) {
        if (multiline === '"""' && line[i] === '\\') i++;
        else if (line.startsWith(multiline, i)) { i += 2; multiline = null; }
      } else if (quoted) {
        if (quoted === '"' && line[i] === '\\') i++;
        else if (line[i] === quoted) quoted = null;
      } else if (line[i] === '#') break;
      else if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
        multiline = line.slice(i, i + 3); i += 2;
      } else if (line[i] === '"' || line[i] === "'") quoted = line[i];
    }
    return { text, start, end: offset };
  });
}

function managedRange(content: string): { start: number; end: number } | undefined {
  const lines = structuralLines(content);
  const begins = lines.filter(line => line.text === GROK_MCP_BEGIN);
  const ends = lines.filter(line => line.text === GROK_MCP_END);
  if (!begins.length && !ends.length) return undefined;
  if (begins.length !== 1 || ends.length !== 1 || ends[0].start < begins[0].end) {
    throw new Error('Damaged MemIndex Grok MCP block; refusing to change config.toml');
  }
  // Markers identify our generated block, not arbitrary user configuration that
  // may have been inserted between them. Refuse rather than discard that data.
  let tableFound = false;
  const keys = new Set<string>();
  for (const { text } of structuralLines(content.slice(begins[0].end, ends[0].start))) {
    if (!text || text.startsWith('#')) continue;
    const table = text.startsWith('[');
    const { keys: key, rest } = tomlKeyPath(table ? text.slice(1) : text);
    if (table ? tableFound || key.join('\0') !== 'mcp_servers\0mcp-search' || !rest.startsWith(']')
      : !tableFound || key.length !== 1 || !['command', 'args', 'enabled', 'startup_timeout_sec'].includes(key[0])
        || keys.has(key[0]) || !rest.startsWith('=')) {
      throw new Error('Unexpected content in MemIndex Grok MCP block; refusing to change config.toml');
    }
    if (table) tableFound = true;
    else keys.add(key[0]);
  }
  if (!tableFound) throw new Error('Missing table in MemIndex Grok MCP block; refusing to change config.toml');
  return { start: begins[0].start > 0 ? begins[0].start - 1 : 0, end: ends[0].end };
}

function withoutManagedBlock(content: string): string {
  const range = managedRange(content);
  if (!range) return content;
  const prefix = content.slice(0, range.start);
  const suffix = content.slice(range.end);
  return prefix + (prefix && suffix && !prefix.endsWith('\n') ? '\n' : '') + suffix;
}

function tomlKeyPath(text: string): { keys: string[]; rest: string } {
  const keys: string[] = [];
  let remaining = text.trimStart();
  for (;;) {
    const token = /^("(?:\\.|[^"\\])*"|'[^']*'|[A-Za-z0-9_-]+)/.exec(remaining)?.[0];
    if (!token) break;
    keys.push(token.startsWith('"')
      ? JSON.parse(token.replace(/\\U([0-9A-Fa-f]{8})/g, (_, hex) =>
        JSON.stringify(String.fromCodePoint(parseInt(hex, 16))).slice(1, -1)))
      : token.startsWith("'") ? token.slice(1, -1) : token);
    remaining = remaining.slice(token.length).trimStart();
    if (!remaining.startsWith('.')) break;
    remaining = remaining.slice(1).trimStart();
  }
  return { keys, rest: remaining };
}

function assertNoForeignMcp(content: string): void {
  let inMcpTable = false;
  for (const { text } of structuralLines(content)) {
    if (!text || text.startsWith('#')) continue;
    const table = text.startsWith('[');
    const { keys } = tomlKeyPath(table ? text.replace(/^\[\[?/, '') : text);
    if (table) {
      inMcpTable = keys.length === 1 && keys[0] === 'mcp_servers';
      if (keys[0] === 'mcp_servers' && keys[1] === 'mcp-search') {
        throw new Error('mcp-search is already configured outside the MemIndex managed block');
      }
    } else if ((keys[0] === 'mcp_servers' && (keys.length === 1 || keys[1] === 'mcp-search'))
      || (inMcpTable && keys[0] === 'mcp-search')) {
      throw new Error('Conflicting MCP configuration; refusing to overwrite user settings');
    }
  }
}

function writeInstallFiles(files: Array<{ path: string; content: string }>): void {
  const staged = files.map(file => {
    let symbolic = false;
    try { symbolic = lstatSync(file.path).isSymbolicLink(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    // Commit and rollback the dotfile target, keeping the user's link intact.
    // A broken link fails realpath before either integration file is changed.
    const path = symbolic ? realpathSync(file.path) : file.path;
    return { ...file, path, temporary: `${path}.memindex-${randomUUID()}.tmp`,
      original: existsSync(path) ? readFileSync(path) : undefined,
      mode: existsSync(path) ? statSync(path).mode & 0o777 : 0o600,
      committed: false,
    };
  });
  try {
    // Stage both complete files before exposing either enabled integration.
    for (const file of staged) writeFileSync(file.temporary, file.content, { flag: 'wx', mode: file.mode });
    for (const file of staged) {
      renameSync(file.temporary, file.path);
      file.committed = true;
    }
  } catch (error) {
    for (const file of staged.slice().reverse()) {
      if (!file.committed) continue;
      if (file.original === undefined) unlinkSync(file.path);
      else writeFileSync(file.path, file.original);
    }
    throw error;
  } finally {
    for (const file of staged) if (existsSync(file.temporary)) unlinkSync(file.temporary);
  }
}

function readConfig(file: string): string { return existsSync(file) ? readFileSync(file, 'utf8') : ''; }
function isOwnedHooks(file: string): boolean {
  try { return JSON.parse(readFileSync(file, 'utf8')).memindexManaged === OWNER; }
  catch { return false; }
}

export function installGrokHooks(): number {
  try {
    const worker = getWorkerServiceAbsolutePath();
    const mcp = getMcpServerAbsolutePath();
    if (!worker || !mcp) throw new Error(`MemIndex runtime scripts not found. ${PLUGIN_NOT_INSTALLED_HINT}`);
    const config = join(grokHome(), 'config.toml');
    const hooks = join(grokHome(), 'hooks', 'memindex.json');
    const current = readConfig(config);
    const range = managedRange(current);
    assertNoForeignMcp(withoutManagedBlock(current));
    if (existsSync(hooks) && !isOwnedHooks(hooks)) throw new Error('hooks/memindex.json is not managed by MemIndex');
    const block = `${GROK_MCP_BEGIN}\n[mcp_servers.mcp-search]\ncommand = ${JSON.stringify(getNodeAbsolutePath())}\nargs = ${JSON.stringify([mcp, '--grok'])}\nenabled = true\nstartup_timeout_sec = 120\n${GROK_MCP_END}\n`;
    const next = range
      ? current.slice(0, range.start) + '\n' + block + current.slice(range.end)
      : current + '\n' + block;
    mkdirSync(dirname(hooks), { recursive: true });
    writeInstallFiles([
      { path: config, content: next },
      { path: hooks, content: JSON.stringify(buildGrokHooksConfig(getBunAbsolutePath(), worker), null, 2) + '\n' },
    ]);
    console.log(`  Grok Build hooks: ${hooks}\n  MCP search and startup context: ${config}`);
    return 0;
  } catch (error) {
    console.error(`Grok Build installation failed: ${(error as Error).message}`);
    return 1;
  }
}

export function uninstallGrokHooks(): number {
  try {
    const config = join(grokHome(), 'config.toml');
    const hooks = join(grokHome(), 'hooks', 'memindex.json');
    const current = readConfig(config);
    const next = withoutManagedBlock(current);
    if (next !== current) writeFileSync(config, next);
    if (isOwnedHooks(hooks)) unlinkSync(hooks);
    console.log('  Removed MemIndex Grok Build hooks and MCP configuration');
    return 0;
  } catch (error) {
    console.error(`Grok Build uninstallation failed: ${(error as Error).message}`);
    return 1;
  }
}

export function checkGrokHooksStatus(): number {
  try {
    const installed = Boolean(managedRange(readConfig(join(grokHome(), 'config.toml'))))
      && isOwnedHooks(join(grokHome(), 'hooks', 'memindex.json'));
    console.log(`  Grok Build hooks + MCP: ${installed ? 'installed' : 'not installed'} (${grokHome()})`);
    return installed ? 0 : 1;
  } catch (error) {
    console.error(`Grok Build status failed: ${(error as Error).message}`);
    return 1;
  }
}

export async function handleGrokCommand(subcommand: string | undefined, _args: string[]): Promise<number> {
  switch (subcommand) {
    case 'install': return installGrokHooks();
    case 'uninstall': return uninstallGrokHooks();
    case 'status': return checkGrokHooksStatus();
    default:
      console.log('Usage: memindex grok <install|uninstall|status>');
      return subcommand === undefined || subcommand === 'help' ? 0 : 1;
  }
}
