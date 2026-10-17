import { closeSync, existsSync, openSync, renameSync, unlinkSync, writeSync } from 'fs';
import path from 'path';
import { resolveDbPath } from '../../shared/paths.js';
import { readServerConnectionSettings, selectRuntime } from '../hooks/runtime-selector.js';
import {
  ExportSourceError,
  openMemoryExport,
  type ExportCounts,
  type ExportHeader,
} from './memory-export.js';
import { EXPORT_FORMAT } from './export-file.js';

/**
 * `memindex export [--project <name>] [--out <file>]`.
 *
 * On a machine that keeps its memory itself, the database is read directly
 * (query-only, beside a running MemIndex). On a machine set up to keep its
 * memory on a MemIndex server, the server's GET /v1/export is saved instead.
 *
 * A file is written as <out>.partial and renamed only once every row is in,
 * so a cut-off export never sits where a whole one should. An existing file is
 * never overwritten. `--out -` writes the file to standard output.
 */

export interface ExportCommandResult {
  /** Where the file was written, or '-' for standard output. */
  out: string;
  project: string | null;
  counts: ExportCounts;
  from: 'this machine' | 'server';
}

const KINDS = { session: 'sessions', prompt: 'prompts', observation: 'observations', summary: 'summaries' } as const;

/** Writes lines to a file descriptor, or to standard output. */
interface LineSink {
  write(line: string): Promise<void>;
}

function fdSink(fd: number): LineSink {
  return {
    async write(text: string) {
      const buffer = Buffer.from(text + '\n', 'utf8');
      let offset = 0;
      while (offset < buffer.length) offset += writeSync(fd, buffer, offset);
    },
  };
}

function stdoutSink(): LineSink {
  return {
    write: (text: string) => new Promise<void>((resolve, reject) => {
      process.stdout.write(text + '\n', error => (error ? reject(error) : resolve()));
    }),
  };
}

/** Write to `<out>.partial`, then move it into place. Refuses to replace an existing file. */
async function writeAtomically(out: string, fill: (sink: LineSink) => Promise<void>): Promise<void> {
  if (existsSync(out)) {
    throw new ExportSourceError(`${out} already exists. Choose another name with --out; nothing was written.`);
  }
  const partial = `${out}.partial`;
  let fd: number;
  try {
    // Owner-only: the file holds every prompt and memory.
    fd = openSync(partial, 'wx', 0o600);
  } catch (error) {
    throw new ExportSourceError(
      `Could not create ${partial} (${error instanceof Error ? error.message : String(error)}); nothing was written.`,
    );
  }
  let finished = false;
  try {
    await fill(fdSink(fd));
    closeSync(fd);
    finished = true;
    if (existsSync(out)) {
      throw new ExportSourceError(`${out} appeared while exporting. The export is kept at ${partial}.`);
    }
    renameSync(partial, out);
  } catch (error) {
    if (!finished) {
      closeSync(fd);
      unlinkSync(partial);
    }
    throw error;
  }
}

async function exportLocal(dbPath: string, project: string | null, out: string): Promise<ExportCounts> {
  const exported = openMemoryExport(dbPath, { project });
  try {
    const fill = async (sink: LineSink) => {
      for (const text of exported.lines()) await sink.write(text);
    };
    if (out === '-') await fill(stdoutSink());
    else await writeAtomically(out, fill);
    return exported.header.counts;
  } finally {
    exported.close();
  }
}

/** Save the server's export, checking every row the header promises arrived. */
async function exportFromServer(
  project: string | null,
  out: string,
  connection: { serverBaseUrl: string; apiKey: string },
  fetchImpl: typeof fetch,
): Promise<ExportCounts> {
  if (!connection.serverBaseUrl || !connection.apiKey) {
    throw new ExportSourceError(
      'This machine is set up to keep its memory on a MemIndex server, but its server address or key is missing. ' +
      'Run npx memindex install again, then export.',
    );
  }
  // Appended to the configured address, as the hooks' client does, so a server
  // behind a path prefix (https://host/memindex) is reached at its own /v1/export.
  const url = new URL(`${connection.serverBaseUrl.replace(/\/+$/, '')}/v1/export`);
  if (project) url.searchParams.set('project', project);
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${connection.apiKey}` } });
  if (!response.ok || !response.body) {
    let message = '';
    try { message = ((await response.json()) as { message?: string; error?: string }).message ?? ''; } catch { /* not JSON */ }
    throw new ExportSourceError(`The MemIndex server would not export (HTTP ${response.status})${message ? `: ${message}` : ''}.`);
  }

  const fill = async (sink: LineSink) => {
    const seen: ExportCounts = { sessions: 0, prompts: 0, observations: 0, summaries: 0 };
    let header: ExportHeader | null = null;
    const take = async (text: string) => {
      if (text.trim() === '') return;
      if (!header) {
        const parsed = JSON.parse(text) as ExportHeader;
        if (parsed?.format !== EXPORT_FORMAT) throw new ExportSourceError('The MemIndex server did not send an export file.');
        header = parsed;
      } else {
        const kind = (JSON.parse(text) as { kind?: keyof typeof KINDS }).kind;
        if (kind && kind in KINDS) seen[KINDS[kind]]++;
      }
      await sink.write(text);
    };
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      pending += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf('\n')) >= 0) {
        await take(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
      }
    }
    pending += decoder.decode();
    await take(pending);
    const promised = (header as ExportHeader | null)?.counts;
    if (!promised || (Object.keys(KINDS) as Array<keyof typeof KINDS>).some(kind => promised[KINDS[kind]] !== seen[KINDS[kind]])) {
      throw new ExportSourceError('The export from the MemIndex server was cut off before it finished. Nothing was kept; run it again.');
    }
    return seen;
  };

  let counts: ExportCounts | null = null;
  const run = async (sink: LineSink) => { counts = await fill(sink); };
  if (out === '-') await run(stdoutSink());
  else await writeAtomically(out, run);
  return counts!;
}

export async function runMemoryExportCommand(
  opts: { project?: string; out: string },
  deps: {
    dbPath?: string;
    runtime?: () => 'worker' | 'server';
    serverConnection?: () => { serverBaseUrl: string; apiKey: string };
    fetchImpl?: typeof fetch;
  } = {},
): Promise<ExportCommandResult> {
  const project = opts.project?.trim() ? opts.project.trim() : null;
  const out = opts.out === '-' ? '-' : path.resolve(opts.out);
  if ((deps.runtime ?? selectRuntime)() === 'server') {
    const connection = (deps.serverConnection ?? readServerConnectionSettings)();
    const counts = await exportFromServer(project, out, connection, deps.fetchImpl ?? fetch);
    return { out, project, counts, from: 'server' };
  }
  const counts = await exportLocal(deps.dbPath ?? resolveDbPath(), project, out);
  return { out, project, counts, from: 'this machine' };
}

export function formatExportReport(result: ExportCommandResult): string[] {
  const scope = result.project ? `the ${result.project} project` : 'all projects';
  return [
    '',
    `Exported your memory (${scope}, from ${result.from === 'server' ? 'your MemIndex server' : 'this machine'})`,
    `  Sessions:     ${result.counts.sessions}`,
    `  Prompts:      ${result.counts.prompts}`,
    `  Observations: ${result.counts.observations}`,
    `  Summaries:    ${result.counts.summaries}`,
    ...(result.out === '-' ? [] : [`  File:         ${result.out}`]),
    '',
    `Bring it into any MemIndex with: npx memindex import --from <file>`,
  ];
}

