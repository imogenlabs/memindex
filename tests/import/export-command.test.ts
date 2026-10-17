import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { ExportSourceError } from '../../src/services/import/memory-export.js';
import { formatExportReport, runMemoryExportCommand } from '../../src/services/import/export-command.js';
import { readExportFile } from '../../src/services/import/export-file.js';
import { buildOldPluginDatabase, makeTempDir, removeTempDir } from './fixtures.js';

// AMEM-70: `memindex export`. Fixture databases and files in temp folders only;
// the server is a fake fetch, so nothing reaches a real MemIndex.

let root: string;
let dbPath: string;
const onThisMachine = { runtime: () => 'worker' as const };

beforeEach(() => {
  root = makeTempDir('memindex-export-command-');
  dbPath = buildOldPluginDatabase(join(root, 'memindex'), 66);
});

afterEach(() => {
  removeTempDir(root);
});

function serverExport(lines: string[], status = 200): typeof fetch {
  return (async (_url: string | URL | Request, _init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split mid-line, the way a network delivers it.
        const bytes = new TextEncoder().encode(lines.join('\n') + '\n');
        for (let offset = 0; offset < bytes.length; offset += 7) controller.enqueue(bytes.slice(offset, offset + 7));
        controller.close();
      },
    });
    return new Response(status === 200 ? body : JSON.stringify({ message: 'Your role does not allow this action' }), { status });
  }) as typeof fetch;
}

const header = (counts: Record<string, number>) => JSON.stringify({ format: 'memindex-export', version: 1, exported_at: '2026-10-16T12:00:00.000Z', project: null, counts });
const session = JSON.stringify({ kind: 'session', row: { content_session_id: 'c1', memory_session_id: 'm1', project: 'alpha', started_at: '2026-10-01T00:00:00.000Z', started_at_epoch: 1759276800000 } });
const observation = JSON.stringify({ kind: 'observation', row: { memory_session_id: 'm1', project: 'alpha', type: 'discovery', title: 'Hosted row', created_at: '2026-10-01T00:00:01.000Z', created_at_epoch: 1759276801000 } });

describe('memindex export on this machine', () => {
  it('writes the whole file, then moves it into place', async () => {
    const out = join(root, 'mine.memindex.jsonl');
    const result = await runMemoryExportCommand({ out }, { ...onThisMachine, dbPath });
    expect(result).toMatchObject({ out, project: null, from: 'this machine', counts: { sessions: 3, prompts: 2, observations: 3, summaries: 1 } });
    expect(readExportFile(out).payload.observations.length).toBe(3);
    expect(readdirSync(root).filter(name => name.endsWith('.partial'))).toEqual([]);
    // Only its owner can read it: it holds every prompt and memory.
    expect(statSync(out).mode & 0o777).toBe(0o600);
    const report = formatExportReport(result).join('\n');
    expect(report).toContain('Observations: 3');
    expect(report).toContain(out);
  });

  it('exports one project', async () => {
    const out = join(root, 'alpha.memindex.jsonl');
    const result = await runMemoryExportCommand({ out, project: 'alpha' }, { ...onThisMachine, dbPath });
    expect(result.counts).toEqual({ sessions: 1, prompts: 1, observations: 1, summaries: 1 });
    expect(JSON.parse(readFileSync(out, 'utf8').split('\n')[0]!).project).toBe('alpha');
  });

  it('never overwrites a file that is already there', async () => {
    const out = join(root, 'taken.memindex.jsonl');
    writeFileSync(out, 'keep me');
    await expect(runMemoryExportCommand({ out }, { ...onThisMachine, dbPath })).rejects.toThrow(ExportSourceError);
    expect(readFileSync(out, 'utf8')).toBe('keep me');
    expect(existsSync(`${out}.partial`)).toBe(false);
  });

  it('says so when there is no memory to export', async () => {
    const out = join(root, 'none.memindex.jsonl');
    await expect(runMemoryExportCommand({ out }, { ...onThisMachine, dbPath: join(root, 'missing.db') }))
      .rejects.toThrow('nothing to export');
    expect(existsSync(out)).toBe(false);
  });
});

describe('memindex export on a machine that keeps its memory on a server', () => {
  const onServer = {
    runtime: () => 'server' as const,
    serverConnection: () => ({ serverBaseUrl: 'http://127.0.0.1:1', apiKey: 'cm_test' }),
  };

  it('saves the server\'s export when every promised row arrived', async () => {
    const out = join(root, 'hosted.memindex.jsonl');
    let asked = '';
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      asked = `${String(url)} ${JSON.stringify(init?.headers)}`;
      return serverExport([header({ sessions: 1, prompts: 0, observations: 1, summaries: 0 }), session, observation])(url, init);
    }) as typeof fetch;
    const result = await runMemoryExportCommand({ out, project: 'alpha' }, { ...onServer, fetchImpl });
    expect(asked).toContain('/v1/export?project=alpha');
    expect(asked).toContain('Bearer cm_test');
    expect(result).toMatchObject({ from: 'server', counts: { sessions: 1, prompts: 0, observations: 1, summaries: 0 } });
    expect(readExportFile(out).payload.observations.length).toBe(1);
  });

  it('keeps a server address\'s path prefix', async () => {
    let asked = '';
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      asked = String(url);
      return serverExport([header({ sessions: 1, prompts: 0, observations: 1, summaries: 0 }), session, observation])(url, init);
    }) as typeof fetch;
    await runMemoryExportCommand({ out: join(root, 'prefixed.memindex.jsonl') }, {
      ...onServer, serverConnection: () => ({ serverBaseUrl: 'https://example.test/memindex/', apiKey: 'cm_test' }), fetchImpl,
    });
    expect(asked).toBe('https://example.test/memindex/v1/export');
  });

  it('keeps nothing when the download was cut off', async () => {
    const out = join(root, 'cut.memindex.jsonl');
    const fetchImpl = serverExport([header({ sessions: 1, prompts: 0, observations: 2, summaries: 0 }), session, observation]);
    await expect(runMemoryExportCommand({ out }, { ...onServer, fetchImpl })).rejects.toThrow('cut off');
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.partial`)).toBe(false);
  });

  it('passes on the server\'s refusal', async () => {
    const out = join(root, 'refused.memindex.jsonl');
    await expect(runMemoryExportCommand({ out }, { ...onServer, fetchImpl: serverExport([], 403) }))
      .rejects.toThrow('Your role does not allow this action');
    expect(existsSync(out)).toBe(false);
  });
});
