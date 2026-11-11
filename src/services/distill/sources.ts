import { isConnectionRefusedError } from '../../shared/connection-errors.js';
import { verifiedWorkerAuth, WorkerIdentityError } from '../../shared/worker-auth.js';
import { buildWorkerUrl } from '../../shared/worker-utils.js';
import { toLocalObservationShape } from '../context/ServerContextRows.js';
import type { ServerClient } from '../hooks/server-client.js';
import { groupByNearest, groupByWords, NEIGHBOURS, shareWording, type DistillNote } from './group.js';

export class SourceUnavailableError extends Error {}

export interface DistillSource {
  /** Where the notes were read from, in the words shown to the user. */
  label: string;
  /** How notes were grouped, shown so nobody mistakes word matching for meaning. */
  grouping: string;
  /** Set when the source could not give every note, so the run says so instead of silently reading less. */
  limitNote?: string;
  load(): Promise<DistillNote[]>;
  group(notes: DistillNote[], minNotes: number): Promise<string[][]>;
}

/** Notes worth looking at: decisions and fixes, plus any note that spells out a numbered procedure. */
const SCAN_LIMIT = 1000;
const SEED_LIMIT = 150;
const PAGE = 100;
const PARALLEL = 4;
/** How many search results to read per note before keeping only the notes being grouped. */
const SEARCH_WIDTH = 25;

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;
const defaultFetch: Fetcher = async (path, init) => {
  const url = buildWorkerUrl(path);
  return fetch(url, await verifiedWorkerAuth(url, init ?? {}));
};

interface WorkerRow { id: number | string; type?: string; title?: string | null; narrative?: string | null; text?: string | null; facts?: string | string[] | null; created_at_epoch?: number }

/** Facts arrive as a JSON list of strings (or already a list). A note's decision is often stated only there. */
function factLines(facts: WorkerRow['facts']): string[] {
  if (Array.isArray(facts)) return facts.filter((f): f is string => typeof f === 'string');
  if (typeof facts !== 'string' || !facts.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(facts);
    return Array.isArray(parsed) ? parsed.filter((f): f is string => typeof f === 'string') : [];
  } catch {
    return [];
  }
}

function toNote(row: WorkerRow): DistillNote {
  const text = [String(row.narrative ?? row.text ?? ''), ...factLines(row.facts)].filter(Boolean).join('\n');
  return { id: String(row.id), type: String(row.type ?? ''), title: String(row.title ?? ''), text, epoch: Number(row.created_at_epoch ?? 0) };
}

function interesting(note: DistillNote): boolean {
  return note.type === 'decision' || note.type === 'bugfix' || /^\s*(?:\d{1,2}[.)]|step\s*\d)/im.test(note.text);
}

async function groupWithSearch(notes: DistillNote[], minNotes: number, search: (query: string, limit: number) => Promise<Array<number | string>>): Promise<string[][]> {
  const nearest = new Map<string, string[]>();
  const near = Math.max(NEIGHBOURS, minNotes - 1);
  // Search also returns summaries and older notes that were not read in; they would fill the nearest slots and keep
  // real matches apart. Ask for more, then keep only notes being grouped.
  const known = new Set(notes.map(note => note.id));
  const queue = [...notes];
  const worker = async (): Promise<void> => {
    for (let note = queue.shift(); note; note = queue.shift()) {
      const query = `${note.title} ${note.text}`.replace(/\s+/g, ' ').trim().slice(0, 300);
      const found = await search(query, SEARCH_WIDTH);
      nearest.set(note.id, found.map(String).filter(id => id !== note.id && known.has(id)).slice(0, near));
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  const byId = new Map(notes.map(note => [note.id, note]));
  return groupByNearest(notes.map(note => note.id), nearest, minNotes, (a, b) => shareWording(byId.get(a)!, byId.get(b)!));
}

export function workerSource(project: string, request: Fetcher = defaultFetch): DistillSource {
  const get = async (path: string): Promise<any> => {
    let response: Response;
    try {
      response = await request(path);
    } catch (error) {
      if (isConnectionRefusedError(error)) throw new SourceUnavailableError('The MemIndex worker is not running. Start it with: npx memindex start');
      if (error instanceof WorkerIdentityError) throw new SourceUnavailableError(error.message);
      throw error;
    }
    if (response.status === 401 || response.status === 403) throw new SourceUnavailableError(`The worker refused the request (${response.status}).`);
    if (!response.ok) throw new Error(`the worker answered ${response.status}`);
    return response.json();
  };
  return {
    label: 'this machine',
    grouping: "grouped with this machine's own search, keeping only notes that also share wording",
    async load() {
      const notes: DistillNote[] = [];
      for (let offset = 0; offset < SCAN_LIMIT; offset += PAGE) {
        const page = await get(`/api/observations?project=${encodeURIComponent(project)}&limit=${PAGE}&offset=${offset}`) as { items?: WorkerRow[]; hasMore?: boolean };
        notes.push(...(page.items ?? []).map(toNote).filter(interesting));
        if (!page.hasMore) break;
      }
      return notes.sort((a, b) => b.epoch - a.epoch).slice(0, SEED_LIMIT);
    },
    async group(notes, minNotes) {
      return groupWithSearch(notes, minNotes, async (query, limit) => {
        const found = await get(`/api/search?query=${encodeURIComponent(query)}&type=observations&limit=${limit}&format=json&project=${encodeURIComponent(project)}`) as { observations?: Array<{ id: number | string }> };
        return (found.observations ?? []).map(row => row.id);
      });
    },
  };
}

type ServerReader = Pick<ServerClient, 'contextObservations' | 'searchObservations'>;
export const SERVER_LIST_LIMIT = 50;

export function serverSource(client: ServerReader, projectId: string): DistillSource {
  const byMeaning = 'grouped by meaning with your server\'s search, keeping only notes that also share wording';
  let grouping = byMeaning;
  return {
    label: 'your MemIndex server',
    get grouping() { return grouping; },
    limitNote: `Read the ${SERVER_LIST_LIMIT} newest notes: that is the most the server lists at once.`,
    async load() {
      const reply = await client.contextObservations({ projectId, limit: SERVER_LIST_LIMIT }) as unknown as { memories?: any[]; observations?: any[] };
      return (reply.memories ?? reply.observations ?? [])
        .filter(row => row.kind !== 'summary')
        .map(row => toNote(toLocalObservationShape(row, projectId, undefined)))
        .filter(interesting);
    },
    async group(notes, minNotes) {
      try {
        const groups = await groupWithSearch(notes, minNotes, async (query, limit) => {
          const found = await client.searchObservations({ projectId, query, limit });
          return found.observations.map(row => row.id);
        });
        grouping = byMeaning;
        return groups;
      } catch {
        grouping = 'grouped by shared words because the server\'s search failed';
        return groupByWords(notes, 0.2, minNotes);
      }
    },
  };
}
