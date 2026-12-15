#!/usr/bin/env node

import { statSync, writeFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { SettingsDefaultsManager } from '../src/shared/SettingsDefaultsManager.js';
import { WORKER_JSON_BODY_LIMIT_BYTES } from '../src/shared/worker-http-limits.js';
import { resolveDataDir } from '../src/shared/paths.js';
import { writeJsonFileAtomic } from '../src/shared/atomic-json.js';
import { formatHostForUrl } from '../src/shared/worker-url.js';
import { withWorkerAuth } from '../src/shared/worker-auth.js';
import type {
  ObservationRecord,
  SdkSessionRecord,
  SessionSummaryRecord,
  UserPromptRecord,
  ExportData
} from './types/export.js';

const WORKER_FETCH_TIMEOUT_MS = 30_000;

function parseWorkerPort(rawPort: unknown): number {
  if (typeof rawPort !== 'string' || rawPort.trim() === '') {
    throw new Error('Invalid MEMINDEX_WORKER_PORT in settings.json: missing');
  }

  const normalized = rawPort.trim();
  const port = Number.parseInt(normalized, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== normalized) {
    throw new Error(`Invalid MEMINDEX_WORKER_PORT in settings.json: ${rawPort}`);
  }
  return port;
}

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WORKER_FETCH_TIMEOUT_MS);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`Worker request timed out after ${WORKER_FETCH_TIMEOUT_MS}ms: ${url}`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchSdkSessions(baseUrl: string, memorySessionIds: string[], promptIds: number[]): Promise<SdkSessionRecord[]> {
  const post = async (body: string): Promise<SdkSessionRecord[]> => {
    const response = await fetchWithTimeout(`${baseUrl}/api/sdk-sessions/batch`, withWorkerAuth({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }));
    if (response.ok) return response.json();
    const message = await response.text();
    throw new Error(`Failed to fetch SDK sessions: ${response.status} ${response.statusText} ${message}`.trim());
  };

  const body = JSON.stringify({ memorySessionIds, ...(promptIds.length ? { promptIds } : {}) });
  if (Buffer.byteLength(body) <= WORKER_JSON_BODY_LIMIT_BYTES) return post(body);

  // The worker chunks SQLite bindings only after parsing the HTTP body. Split
  // larger lookups here, then restore its unique, newest-first session list.
  const sessions = new Map<number, SdkSessionRecord>();
  for (const [prefix, ids] of [
    ['{"memorySessionIds":[', memorySessionIds],
    ['{"memorySessionIds":[],"promptIds":[', promptIds],
  ] as const) {
    const emptySize = Buffer.byteLength(prefix + ']}');
    let bytes = emptySize;
    const rows: string[] = [];
    const flush = async () => {
      const batch = await post(prefix + rows.join(',') + ']}');
      for (const session of batch) sessions.set(session.id, session);
      rows.length = 0;
      bytes = emptySize;
    };
    for (const id of ids) {
      const encoded = JSON.stringify(id);
      const size = Buffer.byteLength(encoded);
      if (emptySize + size > WORKER_JSON_BODY_LIMIT_BYTES) {
        throw new Error('A session reference exceeds the worker request limit.');
      }
      if (bytes + size + (rows.length ? 1 : 0) > WORKER_JSON_BODY_LIMIT_BYTES) await flush();
      bytes += size + (rows.length ? 1 : 0);
      rows.push(encoded);
    }
    if (rows.length) await flush();
  }
  return [...sessions.values()].sort((a, b) => b.started_at_epoch - a.started_at_epoch);
}

export async function exportMemories(query: string, outputFile: string, project?: string) {
  const settings = SettingsDefaultsManager.loadFromFile(join(resolveDataDir(), 'settings.json'));
  const port = parseWorkerPort(settings.MEMINDEX_WORKER_PORT);
  const baseUrl = `http://${formatHostForUrl(settings.MEMINDEX_WORKER_HOST)}:${port}`;

  console.log(`🔍 Searching for: "${query}"${project ? ` (project: ${project})` : ' (all projects)'}`);

  const observationType = /^type:([a-z0-9]+(?:[-_][a-z0-9]+)*)$/.exec(query)?.[1];
  const params = new URLSearchParams({
    query: observationType ? '' : query,
    // Full-history and keyword exports both use the worker's strict export format.
    format: 'export',
    limit: '999999',
    // Exports include saved history, independent of interactive search recency.
    // The explicit range also permits the documented empty-query full export.
    dateStart: '1970-01-01T00:00:00.000Z',
  });
  if (observationType) {
    params.set('type', 'observations');
    params.set('obs_type', observationType);
  }
  if (project) params.set('project', project);

  console.log('📡 Fetching all memories via hybrid search...');
  const searchResponse = await fetchWithTimeout(`${baseUrl}/api/search?${params.toString()}`, withWorkerAuth({}));
  if (!searchResponse.ok) {
    throw new Error(`Failed to search: ${searchResponse.status} ${searchResponse.statusText}`);
  }
  const searchData = await searchResponse.json();
  // Older workers answer unknown formats with a text result, even when the read failed.
  // Full-history requests use the export format too, so they need the same response check.
  if (!Array.isArray(searchData?.observations)) {
    throw new Error('Failed to search: expected structured export results. Update the worker and retry.');
  }

  const observations: ObservationRecord[] = searchData.observations || [];
  const summaries: SessionSummaryRecord[] = searchData.sessions || [];
  const prompts: Array<UserPromptRecord & { id?: number; memory_session_id?: string | null }> = searchData.prompts || [];

  console.log(`✅ Found ${observations.length} observations`);
  console.log(`✅ Found ${summaries.length} session summaries`);
  console.log(`✅ Found ${prompts.length} user prompts`);

  const memorySessionIds = new Set<string>();
  observations.forEach((o) => {
    if (o.memory_session_id) memorySessionIds.add(o.memory_session_id);
  });
  summaries.forEach((s) => {
    if (s.memory_session_id) memorySessionIds.add(s.memory_session_id);
  });
  prompts.forEach((p) => {
    if (p.memory_session_id) memorySessionIds.add(p.memory_session_id);
  });

  const promptIds = prompts.map(p => p.id).filter((id): id is number =>
    typeof id === 'number' && Number.isSafeInteger(id) && id > 0);

  console.log('📡 Fetching SDK sessions metadata...');
  let sessions: SdkSessionRecord[] = [];
  if (memorySessionIds.size > 0 || promptIds.length > 0) {
    sessions = await fetchSdkSessions(baseUrl, [...memorySessionIds], promptIds);
  }
  console.log(`✅ Found ${sessions.length} SDK sessions`);

  const exportData: ExportData = {
    exportedAt: new Date().toISOString(),
    exportedAtEpoch: Date.now(),
    query,
    project,
    totalObservations: observations.length,
    totalSessions: sessions.length,
    totalSummaries: summaries.length,
    totalPrompts: prompts.length,
    observations,
    sessions,
    summaries,
    prompts
  };

  let streamTarget = false;
  try {
    const target = statSync(outputFile);
    streamTarget = target.isCharacterDevice() || target.isFIFO();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  }
  if (streamTarget) writeFileSync(outputFile, JSON.stringify(exportData, null, 2));
  else writeJsonFileAtomic(outputFile, exportData);

  console.log(`\n📦 Export complete!`);
  console.log(`📄 Output: ${outputFile}`);
  console.log(`📊 Stats:`);
  console.log(`   • ${exportData.totalObservations} observations`);
  console.log(`   • ${exportData.totalSessions} sessions`);
  console.log(`   • ${exportData.totalSummaries} summaries`);
  console.log(`   • ${exportData.totalPrompts} prompts`);
}

function isDirectRun(): boolean {
  if (process.env.MEMINDEX_EXPORT_MEMORIES_NO_MAIN === '1') {
    return false;
  }
  return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isDirectRun()) {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error('Usage: npx tsx scripts/export-memories.ts <query> <output-file> [--project=name]');
    console.error('Example: npx tsx scripts/export-memories.ts "windows" windows-memories.json --project=memindex');
    console.error('         npx tsx scripts/export-memories.ts "authentication" auth.json');
    process.exit(1);
  }

  const [query, outputFile, ...flags] = args;
  const project = flags.find(f => f.startsWith('--project='))?.split('=')[1];

  exportMemories(query, outputFile, project).catch((error) => {
    console.error('❌ Export failed:', error);
    process.exit(1);
  });
}
