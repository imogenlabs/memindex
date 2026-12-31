import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'fs';
import { basename, dirname, isAbsolute, join, relative } from 'path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { open, type FileHandle } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { CLAUDE_CONFIG_DIR } from '../../shared/paths.js';
import { expandHome } from '../../shared/expand-home.js';
import { cwdToDashed } from '../context/ObservationCompiler.js';
import { getProjectWriteContextAsync } from '../../utils/project-name.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { getRedactionConfig, redactSensitive } from '../../utils/redaction.js';
import { stripBalancedMemoryTags } from '../../utils/memory-tags.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';

function cleanOptional(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const cleaned = stripMemoryTags(value);
  return cleaned.length ? cleaned : undefined;
}

/**
 * Strip memory tags and redact configured secrets from note prose without
 * altering surrounding whitespace on clean notes, so existing content_hash
 * replay deduplication and stored note formatting remain byte-for-byte intact.
 */
function cleanBody(value: string): string {
  const withoutTags = stripBalancedMemoryTags(value).text;
  return redactSensitive(withoutTags, getRedactionConfig()).redacted;
}

const MD_EXT = '.md';
const JSONL_EXT = '.jsonl';
const INDEX_FILE = 'MEMORY.md';
const MEMORY_SUBDIR = 'memory';
const CWD_SNIFF_BYTES = 16_384;
export const MAX_MEMORY_FILE_BYTES = 64 * 1024;
const OPEN_NO_FOLLOW_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

export function claudeProjectsDir(): string {
  return join(CLAUDE_CONFIG_DIR, 'projects');
}

export function memoryDirForCwd(cwd: string): string {
  return join(claudeProjectsDir(), cwdToDashed(cwd), MEMORY_SUBDIR);
}

export class MemorySourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemorySourceError';
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isWithin(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function resolveSourceWithinRoot(source: string, root: string): { resolved: string; rootReal: string } {
  const expanded = expandHome(source);
  if (!existsSync(expanded)) {
    throw new MemorySourceError(`memory ingest source not found: ${expanded}`);
  }
  if (!statSync(expanded).isDirectory()) {
    throw new MemorySourceError(`memory ingest source is not a directory: ${expanded}`);
  }
  if (!existsSync(root)) {
    throw new MemorySourceError(`Claude Code projects directory not found: ${root}`);
  }
  const resolved = realpathSync(expanded);
  const rootReal = realpathSync(root);
  if (!isWithin(resolved, rootReal)) {
    throw new MemorySourceError(
      `memory ingest reads only Claude Code's projects directory (${root}); ${expanded} is outside it`,
    );
  }
  return { resolved, rootReal };
}

export interface MemoryFrontmatter {
  name?: string;
  description?: string;
  type?: string;
  originSessionId?: string;
  nodeType?: string;
}

const YAML_ESCAPES: Readonly<Record<string, string>> = {
  '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n',
  v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"',
  '/': '/', '\\': '\\', N: '\u0085', _: '\u00a0', L: '\u2028', P: '\u2029',
};

/** Decode the single-line scalar styles used by these known frontmatter keys. */
function unquote(value: string): string {
  const v = value.trim();
  if (v.length < 2) return v;
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (!v.startsWith('"') || !v.endsWith('"')) return v;

  // One pass: a decoded backslash must not start a second escape. Unknown or
  // malformed escapes stay literal so a bad metadata value cannot drop a note.
  return v.slice(1, -1).replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (match, escape: string) => {
    if (escape.length === 1) return YAML_ESCAPES[escape] ?? match;
    const codePoint = Number.parseInt(escape.slice(1), 16);
    return codePoint <= 0x10ffff && !(codePoint >= 0xd800 && codePoint <= 0xdfff)
      ? String.fromCodePoint(codePoint)
      : match;
  });
}

export function parseMemoryFrontmatter(raw: string): { frontmatter: MemoryFrontmatter; body: string } {
  raw = raw.replace(/^\uFEFF/, '');
  const lines = raw.split('\n');
  if (!/^---\r?$/.test(lines[0] ?? '')) return { frontmatter: {}, body: raw };

  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^---\r?$/.test(lines[i])) { close = i; break; }
  }
  if (close === -1) return { frontmatter: {}, body: raw };

  const fm: MemoryFrontmatter = {};
  let topLevelType: string | undefined;
  let inMetadata = false;
  let metadataIndent: number | undefined;
  for (let i = 1; i < close; i++) {
    const line = lines[i];
    const trimmed = line.trimStart();
    // YAML comments do not end a mapping or establish its child indentation.
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - trimmed.length;
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();

    if (indent === 0) {
      inMetadata = key === 'metadata';
      metadataIndent = undefined;
      if (key === 'name') fm.name = unquote(value);
      else if (key === 'description') fm.description = unquote(value);
      else if (key === 'type') topLevelType = unquote(value);
      continue;
    }
    // Only direct children belong to this note's metadata. Unknown fields may
    // contain nested objects or literal examples with the same key names.
    if (inMetadata) {
      metadataIndent ??= indent;
      if (indent !== metadataIndent) continue;
      if (key === 'type') fm.type = unquote(value);
      else if (key === 'originSessionId') fm.originSessionId = unquote(value);
      else if (key === 'node_type') fm.nodeType = unquote(value);
    }
  }

  // Notes written outside Claude Code's Write/Edit stamper keep their type at the root.
  // Preserve the existing stamped value when a file contains both spellings.
  if (fm.type === undefined && topLevelType !== undefined) fm.type = topLevelType;
  const body = lines.slice(close + 1).join('\n').replace(/^\n+/, '');
  return { frontmatter: fm, body };
}

const memoryMarkdown = unified().use(remarkParse);

/** Derive a human title: frontmatter name → first H1 → first H2 → filename stem. */
export function deriveTitle(fileName: string, frontmatter: MemoryFrontmatter, body: string): string {
  if (frontmatter.name && frontmatter.name.trim()) return frontmatter.name.trim();
  let firstH2: string | undefined;
  // A shell comment or Markdown example inside a code block is not a note
  // heading. Use the existing Markdown parser for block context, but retain
  // the source spelling instead of reformatting valid headings.
  for (const node of memoryMarkdown.parse(body).children) {
    if (node.type !== 'heading' || node.position?.start.offset === undefined) continue;
    const line = body.slice(node.position.start.offset, node.position.end.offset).split('\n', 1)[0];
    const h1 = line.match(/^#\s+(.+)/);
    if (h1) return h1[1].trim();
    const h2 = line.match(/^##\s+(.+)/);
    if (h2 && firstH2 === undefined) firstH2 = h2[1].trim();
  }
  return firstH2 ?? basename(fileName, MD_EXT);
}

export interface MemoryFileRef {
  filePath: string;
  fileName: string;
  isIndex: boolean;
  bytes: number;
  mtimeEpoch: number;
  title: string;
  frontmatter: MemoryFrontmatter;
  body: string;
}

export interface MemoryDirRef {
  memoryDir: string;
  encodedName: string;
  cwd?: string;
  project: string;
  files: MemoryFileRef[];
  indexFile?: MemoryFileRef;
  unreadable: Array<{ fileName: string; reason: string }>;
  skipped: Array<{ fileName: string; reason: string }>;
}

export interface ScanOptions {
  all?: boolean;
  root?: string;
}

async function sniffCwd(projectDir: string): Promise<string | undefined> {
  let names: string[];
  try {
    names = readdirSync(projectDir).filter(n => n.endsWith(JSONL_EXT));
  } catch {
    return undefined;
  }
  for (const name of names) {
    const filePath = join(projectDir, name);
    let file: FileHandle | undefined;
    try {
      // A symlinked transcript could point anywhere; only real files are sniffed.
      if (!lstatSync(filePath).isFile()) continue;
      file = await open(filePath, OPEN_NO_FOLLOW_FLAGS);
      const buf = Buffer.alloc(CWD_SNIFF_BYTES);
      const decoder = new StringDecoder('utf8');
      let pending: string[] = [];
      for (;;) {
        // Yield between reads so an unresolved or unfinished transcript does
        // not block other requests in the worker. Do not truncate a valid
        // native record just because a pasted prompt is unusually long.
        const { bytesRead: read } = await file.read(buf, 0, buf.length, null);
        const chunk = read ? decoder.write(buf.subarray(0, read)) : decoder.end();
        // A native user record can exceed one chunk. Parse complete records,
        // stopping at the first cwd without loading the rest of the history.
        const lines = chunk.split('\n');
        const tail = read ? lines.pop()! : '';
        for (const line of lines) {
          const trimmed = (pending.join('') + line).trim();
          pending = [];
          if (!trimmed) continue;
          try {
            const cwd = (JSON.parse(trimmed) as { cwd?: unknown }).cwd;
            if (typeof cwd === 'string' && cwd.trim()) return cwd;
          } catch {
            // A malformed record or an incomplete final write has no cwd.
          }
        }
        if (!read) break;
        if (tail) pending.push(tail);
      }
    } catch {
      // Unreadable transcript — try the next sibling.
    } finally {
      await file?.close();
    }
  }
  return undefined;
}

/** Best-effort project key when no sibling transcript reveals the cwd. */
async function fallbackProject(cwd: string | undefined, encodedName: string): Promise<string> {
  if (cwd) {
    try {
      const primary = (await getProjectWriteContextAsync(cwd)).primary;
      if (primary && primary.trim()) return primary;
    } catch {
    }
    return (await getProjectWriteContextAsync(undefined)).primary;
  }
  const segs = encodedName.replace(/^-+/, '').split('-').filter(Boolean);
  return segs.length ? segs[segs.length - 1] : encodedName;
}

async function readMemoryDir(memoryDir: string): Promise<MemoryDirRef> {
  const projectDir = dirname(memoryDir);
  const encodedName = basename(projectDir);
  const cwd = await sniffCwd(projectDir);
  const project = await fallbackProject(cwd, encodedName);

  const ref: MemoryDirRef = { memoryDir, encodedName, cwd, project, files: [], unreadable: [], skipped: [] };

  for (const name of readdirSync(memoryDir)) {
    if (!name.endsWith(MD_EXT)) continue;
    const filePath = join(memoryDir, name);
    let fd: number | undefined;
    try {
      const linkStat = lstatSync(filePath);
      if (linkStat.isSymbolicLink()) {
        ref.skipped.push({ fileName: name, reason: 'symlink (not followed)' });
        continue;
      }
      if (!linkStat.isFile()) continue;
      fd = openSync(filePath, OPEN_NO_FOLLOW_FLAGS);
      const stat = fstatSync(fd);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_MEMORY_FILE_BYTES) {
        ref.skipped.push({ fileName: name, reason: `larger than ${MAX_MEMORY_FILE_BYTES} bytes` });
        continue;
      }

      const raw = readFileSync(fd, 'utf-8');
      const parsed = parseMemoryFrontmatter(raw);
      // Imported notes bypass the hook/observer capture path and can be synced,
      // so private blocks and redacted secrets come out before deriving titles,
      // dry-run counts, empty-body skips, and truncation.
      const frontmatter: MemoryFrontmatter = {
        ...parsed.frontmatter,
        name: cleanOptional(parsed.frontmatter.name),
        description: cleanOptional(parsed.frontmatter.description),
        type: cleanOptional(parsed.frontmatter.type),
        originSessionId: cleanOptional(parsed.frontmatter.originSessionId),
      };
      const body = cleanBody(parsed.body);
      const isIndex = name === INDEX_FILE;
      const fileRef: MemoryFileRef = {
        filePath,
        fileName: name,
        isIndex,
        bytes: stat.size,
        mtimeEpoch: Math.round(stat.mtimeMs),
        title: deriveTitle(name, frontmatter, body),
        frontmatter,
        body,
      };
      if (isIndex) ref.indexFile = fileRef;
      else ref.files.push(fileRef);
    } catch (error: unknown) {
      ref.unreadable.push({ fileName: name, reason: errorMessage(error) });
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  ref.files.sort((a, b) => a.fileName.localeCompare(b.fileName));
  return ref;
}

function hasMemorySubdir(dir: string): boolean {
  const sub = join(dir, MEMORY_SUBDIR);
  return existsSync(sub) && statSync(sub).isDirectory();
}

export async function scanMemorySource(source: string, options: ScanOptions = {}): Promise<MemoryDirRef[]> {
  const { resolved, rootReal } = resolveSourceWithinRoot(source, options.root ?? claudeProjectsDir());

  if (options.all) {
    const refs: MemoryDirRef[] = [];
    for (const name of readdirSync(resolved)) {
      const memoryDir = join(resolved, name, MEMORY_SUBDIR);
      try {
        if (!statSync(join(resolved, name)).isDirectory() || !hasMemorySubdir(join(resolved, name))) continue;
        if (!isWithin(realpathSync(memoryDir), rootReal)) continue;
      } catch {
        continue;
      }
      try {
        refs.push(await readMemoryDir(memoryDir));
      } catch (error: unknown) {
        refs.push({
          memoryDir,
          encodedName: name,
          project: name,
          files: [],
          unreadable: [{ fileName: MEMORY_SUBDIR, reason: errorMessage(error) }],
          skipped: [],
        });
      }
    }
    refs.sort((a, b) => a.encodedName.localeCompare(b.encodedName));
    return refs;
  }

  const memoryDir = basename(resolved) === MEMORY_SUBDIR || !hasMemorySubdir(resolved)
    ? resolved
    : join(resolved, MEMORY_SUBDIR);
  if (!isWithin(realpathSync(memoryDir), rootReal)) {
    throw new MemorySourceError(`memory ingest reads only Claude Code's projects directory; ${memoryDir} leads outside it`);
  }
  try {
    return [await readMemoryDir(memoryDir)];
  } catch (error: unknown) {
    throw new MemorySourceError(`memory ingest source cannot be read: ${errorMessage(error)}`);
  }
}

export interface MemoryDirCounts {
  encodedName: string;
  project: string;
  cwd?: string;
  cwdResolved: boolean;
  files: number;
  indexSkipped: boolean;
  bytes: number;
  unreadable: number;
  skipped: number;
}

export interface MemoryDryRunReport {
  source: string;
  all: boolean;
  dirs: MemoryDirCounts[];
  totals: {
    dirs: number;
    files: number;
    bytes: number;
    cwdUnresolved: number;
    unreadable: number;
    skipped: number;
  };
}

export async function dryRunMemorySource(source: string, options: ScanOptions = {}): Promise<MemoryDryRunReport> {
  const refs = await scanMemorySource(source, options);
  const dirs: MemoryDirCounts[] = refs.map(ref => ({
    encodedName: ref.encodedName,
    project: ref.project,
    cwd: ref.cwd,
    cwdResolved: !!ref.cwd,
    files: ref.files.length,
    indexSkipped: !!ref.indexFile,
    bytes: ref.files.reduce((n, f) => n + f.bytes, 0),
    unreadable: ref.unreadable.length,
    skipped: ref.skipped.length,
  }));

  return {
    source: expandHome(source),
    all: !!options.all,
    dirs,
    totals: {
      dirs: dirs.length,
      files: dirs.reduce((n, d) => n + d.files, 0),
      bytes: dirs.reduce((n, d) => n + d.bytes, 0),
      cwdUnresolved: dirs.filter(d => !d.cwdResolved).length,
      unreadable: dirs.reduce((n, d) => n + d.unreadable, 0),
      skipped: dirs.reduce((n, d) => n + d.skipped, 0),
    },
  };
}

/** Prose sizes read in the same ladder `doctor`'s `readableBytes` uses: KiB, MiB, GiB, never a 1024 quantity. */
function proseBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (Number((bytes / 1024).toFixed(1)) < 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (Number((bytes / (1024 * 1024)).toFixed(1)) < 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function formatMemoryDryRunReport(report: MemoryDryRunReport): string {
  const lines: string[] = [];
  lines.push(`Memory dry-run (no Haiku, mechanical store) — source: ${report.source}`);
  lines.push(`Mode: ${report.all ? 'all projects' : 'single'}`);
  lines.push('');
  for (const d of report.dirs) {
    const cwdTag = d.cwdResolved ? d.project : `${d.project} (cwd UNRESOLVED)`;
    lines.push(
      `${cwdTag}: ${d.files} files → ${d.files} obs, ${proseBytes(d.bytes)}` +
        (d.indexSkipped ? ', index skipped' : '')
    );
  }
  lines.push('');
  const t = report.totals;
  lines.push(
    `TOTAL: ${t.dirs} memory dirs → ${t.files} files = ~${t.files} observations ` +
      `(${proseBytes(t.bytes)} prose)`
  );
  if (t.cwdUnresolved) {
    lines.push(
      `WARNING: ${t.cwdUnresolved} dir(s) had no sibling transcript to resolve cwd — ` +
        `project key is a best-effort guess and may not merge with live capture.`
    );
  }
  if (t.unreadable) {
    lines.push(`WARNING: ${t.unreadable} file(s) could not be read and would be reported as failed.`);
  }
  if (t.skipped) {
    lines.push(`NOTE: ${t.skipped} file(s) skipped: symlinks are never followed; files over ${MAX_MEMORY_FILE_BYTES} bytes are not notes.`);
  }
  lines.push('NOTE: mechanical store — memory prose is stored as-is, no model spend. Dedup by content_hash.');
  return lines.join('\n');
}

export interface MemoryObservationToStore {
  project: string;
  type: string;
  title: string;
  subtitle: string;
  narrative: string;
  concepts: string[];
  metadata: Record<string, unknown>;
  createdAtEpoch: number;
  sourceFile: string;
  originSessionId?: string;
}

export interface MemoryIngestDeps {
  storeMemoryObservation(obs: MemoryObservationToStore): Promise<{ id: number; deduped: boolean }>;
}

export interface MemoryIngestOptions extends ScanOptions {
  requireCwd?: boolean;
}

export interface MemoryFileIngestResult {
  project: string;
  file: string;
  status: 'stored' | 'deduped' | 'skipped' | 'failed';
  observationId?: number;
  reason?: string;
}

export interface MemoryIngestReport {
  source: string;
  all: boolean;
  dirs: number;
  found: number;
  stored: number;
  deduped: number;
  skipped: number;
  failed: number;
  cwdUnresolvedDirs: number;
  files: MemoryFileIngestResult[];
}

export function buildMemoryObservation(ref: MemoryDirRef, file: MemoryFileRef): MemoryObservationToStore {
  const memoryType = cleanOptional(file.frontmatter.type) ?? 'topic';
  const concepts = ['memory-import', `memory-type:${memoryType}`];
  const description = cleanOptional(file.frontmatter.description);
  const subtitle = description
    ? retainTextHeadTail(description, 300, 0).head
    : `Imported memory (${memoryType})`;
  const originSessionId = cleanOptional(file.frontmatter.originSessionId);
  const titleSource = cleanOptional(file.title) ?? basename(file.fileName, MD_EXT);
  const narrative = cleanBody(file.body);

  const metadata: Record<string, unknown> = {
    source: 'memory-import',
    file: file.fileName,
    memoryType,
    encodedDir: ref.encodedName,
  };
  if (originSessionId) metadata.originSessionId = originSessionId;
  if (ref.cwd) metadata.cwd = ref.cwd;

  return {
    project: ref.project,
    type: 'discovery',
    title: retainTextHeadTail(titleSource, 200, 0).head,
    subtitle,
    narrative,
    concepts,
    metadata,
    createdAtEpoch: file.mtimeEpoch,
    sourceFile: file.fileName,
    originSessionId,
  };
}

export async function ingestMemorySource(
  source: string,
  options: MemoryIngestOptions,
  deps: MemoryIngestDeps
): Promise<MemoryIngestReport> {
  const refs = await scanMemorySource(source, { all: options.all, root: options.root });

  const report: MemoryIngestReport = {
    source: expandHome(source),
    all: !!options.all,
    dirs: refs.length,
    found: 0,
    stored: 0,
    deduped: 0,
    skipped: 0,
    failed: 0,
    cwdUnresolvedDirs: refs.filter(r => !r.cwd).length,
    files: [],
  };

  for (const ref of refs) {
    for (const { fileName, reason } of ref.unreadable) {
      report.found++;
      report.failed++;
      report.files.push({ project: ref.project, file: fileName, status: 'failed', reason });
    }
    for (const { fileName, reason } of ref.skipped) {
      report.found++;
      report.skipped++;
      report.files.push({ project: ref.project, file: fileName, status: 'skipped', reason });
    }
    for (const file of ref.files) {
      report.found++;
      const result: MemoryFileIngestResult = { project: ref.project, file: file.fileName, status: 'stored' };

      if (options.requireCwd && !ref.cwd) {
        result.status = 'skipped';
        result.reason = 'cwd-unresolved';
        report.skipped++;
        report.files.push(result);
        continue;
      }
      if (!file.body.trim()) {
        result.status = 'skipped';
        result.reason = 'empty-body';
        report.skipped++;
        report.files.push(result);
        continue;
      }

      try {
        const observation = buildMemoryObservation(ref, file);
        // The last cleaning pass can remove what the first one left.
        if (!observation.narrative.trim()) {
          result.status = 'skipped';
          result.reason = 'empty-body';
          report.skipped++;
          report.files.push(result);
          continue;
        }
        const { id, deduped } = await deps.storeMemoryObservation(observation);
        result.observationId = id;
        if (deduped) {
          result.status = 'deduped';
          report.deduped++;
        } else {
          report.stored++;
        }
      } catch (err) {
        result.status = 'failed';
        result.reason = err instanceof Error ? err.message : String(err);
        report.failed++;
      }
      report.files.push(result);
    }
  }
  return report;
}
