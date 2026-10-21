import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import path from 'path';
import { homedir } from 'os';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH, DATA_DIR } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import { formatRecalledObservationLine } from './grok-bot-untrusted-text.mjs';

const MAX_LINE_CHARS = 500;
const CCS_ALIGN_TAG = '[ccs-align]';
const CCS_ALIGN_DIRNAME = 'ccs-align';
const MIDDLE_CACHE_FILENAME = 'middle.jsonl';
const CURSOR_FILENAME = 'cursor.json';
const EXCLUDE_MARKS_FILENAME = 'exclude-marks.json';
const RECORD_VERSION = 1;
const EXCLUDE_MARKS_VERSION = 1;

export interface CcsAlignObservationInput {
  id: number;
  type: string;
  title?: string | null;
  subtitle?: string | null;
  facts?: string[];
  created_at?: string | null;
  project?: string | null;
  agent_id?: string | null;
  source?: string;
}

export interface CcsAlignMiddleRecord {
  v: number;
  id: number;
  type: string;
  title: string | null;
  created_at: string | null;
  project: string | null;
  agent_id: string | null;
  source: string;
  line: string;
}

export interface CcsAlignCursor {
  lastRunAt: string;
  lastObservationId: number | null;
  healthPath: string;
  workerPort: number | null;
}

export type ExcludeMarkReason = 'sibling-wall' | 'manual' | 'stripper' | 'secure-isolation';

export interface ExcludeMark {
  observationId: number;
  toolUseIds: (string | number)[];
  reason: ExcludeMarkReason;
  markedAt: string;
  markedBy: string;
}

export interface ExcludeMarksFile {
  v: number;
  marks: ExcludeMark[];
}

export interface CcsAlignConfig {
  enabled: boolean;
  viewerIds: string[];
  triggerTypes: string[];
  triggerConcepts: string[];
  dataRoot: string;
}

function splitCsv(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0);
}

export function loadCcsAlignConfig(
  settingsPath: string = USER_SETTINGS_PATH,
  env: NodeJS.ProcessEnv = process.env,
): CcsAlignConfig {
  const settings = SettingsDefaultsManager.loadFromFile(settingsPath);
  const dataRoot = env.MEMINDEX_DATA_DIR
    ? env.MEMINDEX_DATA_DIR
    : (settings.MEMINDEX_DATA_DIR || path.join(homedir(), '.memindex'));
  return {
    enabled: settings.MEMINDEX_CCS_ALIGN_ENABLED === 'true',
    viewerIds: splitCsv(settings.MEMINDEX_CCS_ALIGN_VIEWER_IDS),
    triggerTypes: splitCsv(settings.MEMINDEX_CCS_ALIGN_TRIGGER_TYPES),
    triggerConcepts: [],
    dataRoot,
  };
}

export function observationMatchesCcsAlignNeedle(
  obs: { type: string; concepts?: string[] },
  triggerTypes: string[],
  triggerConcepts: string[] = [],
): boolean {
  if (triggerTypes.length === 0 && triggerConcepts.length === 0) {
    return false;
  }
  const matchesType = triggerTypes.includes(obs.type);
  const matchesConcept = (obs.concepts ?? []).some(concept => triggerConcepts.includes(concept));
  return matchesType || matchesConcept;
}

export function formatCcsAlignLine(obs: CcsAlignObservationInput, now: Date = new Date()): string {
  return formatRecalledObservationLine(CCS_ALIGN_TAG, obs, now, MAX_LINE_CHARS);
}

export function ccsAlignLineBody(line: string): string {
  const idx = line.indexOf(CCS_ALIGN_TAG);
  return idx >= 0 ? line.slice(idx).trim() : line.trim();
}

export function ccsAlignViewerDir(dataRoot: string, viewerId: string): string {
  return path.join(dataRoot, CCS_ALIGN_DIRNAME, viewerId);
}

export function ccsAlignMiddleCachePath(dataRoot: string, viewerId: string): string {
  return path.join(ccsAlignViewerDir(dataRoot, viewerId), MIDDLE_CACHE_FILENAME);
}

export function ccsAlignCursorPath(dataRoot: string, viewerId: string): string {
  return path.join(ccsAlignViewerDir(dataRoot, viewerId), CURSOR_FILENAME);
}

export function ccsAlignExcludeMarksPath(dataRoot: string, viewerId: string): string {
  return path.join(ccsAlignViewerDir(dataRoot, viewerId), EXCLUDE_MARKS_FILENAME);
}

export function readExcludeMarks(marksPath: string): ExcludeMarksFile {
  const empty: ExcludeMarksFile = { v: EXCLUDE_MARKS_VERSION, marks: [] };
  if (!existsSync(marksPath)) return empty;
  try {
    const parsed = JSON.parse(readFileSync(marksPath, 'utf8')) as ExcludeMarksFile;
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.marks)) {
      return { v: parsed.v ?? EXCLUDE_MARKS_VERSION, marks: parsed.marks };
    }
  } catch { }
  return empty;
}

export function writeExcludeMarks(marksPath: string, data: ExcludeMarksFile): void {
  const dir = path.dirname(marksPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${marksPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, marksPath);
  } catch (error) {
    try { unlinkSync(tmpPath); } catch { }
    throw error;
  }
}

export function addExcludeMark(
  marksPath: string,
  observationId: number,
  toolUseIds: (string | number)[] = [],
  reason: ExcludeMarkReason = 'manual',
  markedBy: string = 'ccs-align',
  now: Date = new Date(),
): ExcludeMarksFile {
  const data = readExcludeMarks(marksPath);
  if (data.marks.some(m => m.observationId === observationId)) {
    return data;
  }
  data.marks.push({
    observationId,
    toolUseIds,
    reason,
    markedAt: now.toISOString(),
    markedBy,
  });
  writeExcludeMarks(marksPath, data);
  return data;
}

export function removeExcludeMark(marksPath: string, observationId: number): ExcludeMarksFile {
  const data = readExcludeMarks(marksPath);
  const before = data.marks.length;
  data.marks = data.marks.filter(m => m.observationId !== observationId);
  if (data.marks.length < before) {
    writeExcludeMarks(marksPath, data);
  }
  return data;
}

export function buildExcludeSet(marks: ExcludeMark[]): {
  excludedObsIds: Set<number>;
  excludedToolUseIds: Set<string | number>;
} {
  const excludedObsIds = new Set<number>();
  const excludedToolUseIds = new Set<string | number>();
  for (const mark of marks) {
    excludedObsIds.add(mark.observationId);
    for (const tid of mark.toolUseIds) {
      excludedToolUseIds.add(tid);
    }
  }
  return { excludedObsIds, excludedToolUseIds };
}

export function assertSafeMiddleCachePath(dataRoot: string, viewerId: string, filePath: string): void {
  const expectedRoot = path.resolve(ccsAlignViewerDir(dataRoot, viewerId));
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(expectedRoot + path.sep) && resolved !== expectedRoot) {
    throw new Error('Refusing CCS Align write outside the seat-owned ccs-align root');
  }
  if (path.basename(resolved) === 'profile.md') {
    throw new Error('Refusing CCS Align write to profile.md');
  }
  if (/(^|[\\/])agents[\\/].*[\\/]memory[\\/]log([\\/]|$)/.test(resolved)) {
    throw new Error('Refusing CCS Align write into agents/**/memory/log (that seam belongs to #3931)');
  }
}

export function buildCcsAlignRecord(obs: CcsAlignObservationInput, now: Date = new Date()): CcsAlignMiddleRecord {
  return {
    v: RECORD_VERSION,
    id: obs.id,
    type: obs.type,
    title: obs.title ?? null,
    created_at: obs.created_at ?? null,
    project: obs.project ?? null,
    agent_id: obs.agent_id ?? null,
    source: obs.source ?? 'worker',
    line: formatCcsAlignLine(obs, now),
  };
}

function parseRecordLine(rawLine: string): CcsAlignMiddleRecord | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as CcsAlignMiddleRecord;
    if (parsed && typeof parsed === 'object' && typeof parsed.line === 'string') {
      return parsed;
    }
  } catch {
  }
  return null;
}

export function readMiddleCache(cachePath: string): CcsAlignMiddleRecord[] {
  if (!existsSync(cachePath)) return [];
  const raw = readFileSync(cachePath, 'utf8');
  const records: CcsAlignMiddleRecord[] = [];
  for (const rawLine of raw.split('\n')) {
    const record = parseRecordLine(rawLine);
    if (record) records.push(record);
  }
  return records;
}

export function appendMiddleCacheRecordsAtomic(
  cachePath: string,
  records: CcsAlignMiddleRecord[],
  excludedObsIds: Set<number> = new Set(),
  replaceExisting: boolean = false,
): { appended: CcsAlignMiddleRecord[]; dropped: number } {
  const dir = path.dirname(cachePath);
  mkdirSync(dir, { recursive: true });

  const existingRaw = !replaceExisting && existsSync(cachePath) ? readFileSync(cachePath, 'utf8') : '';
  const seenIds = new Set<number>();
  const seenBodies = new Set<string>();

  const survivingLines: string[] = [];
  let dropped = 0;
  for (const rawLine of existingRaw.split('\n')) {
    const record = parseRecordLine(rawLine);
    if (!record) continue;
    if (excludedObsIds.has(record.id)) {
      dropped++;
      continue;
    }
    seenIds.add(record.id);
    seenBodies.add(ccsAlignLineBody(record.line));
    survivingLines.push(rawLine.trim());
  }

  const toAppend: CcsAlignMiddleRecord[] = [];
  for (const record of records) {
    if (excludedObsIds.has(record.id)) continue;
    const body = ccsAlignLineBody(record.line);
    if (seenIds.has(record.id) || seenBodies.has(body)) continue;
    seenIds.add(record.id);
    seenBodies.add(body);
    toAppend.push(record);
  }

  if (!replaceExisting && toAppend.length === 0 && dropped === 0) {
    return { appended: [], dropped: 0 };
  }

  const appendedLines = toAppend.map(record => JSON.stringify(record));
  const allLines = [...survivingLines, ...appendedLines];
  const next = allLines.length > 0 ? `${allLines.join('\n')}\n` : '';
  const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, next, 'utf8');
    renameSync(tmpPath, cachePath);
  } catch (error) {
    try { unlinkSync(tmpPath); } catch { }
    throw error;
  }
  return { appended: toAppend, dropped };
}

export function readCursor(cursorPath: string): CcsAlignCursor | null {
  if (!existsSync(cursorPath)) return null;
  try {
    return JSON.parse(readFileSync(cursorPath, 'utf8')) as CcsAlignCursor;
  } catch {
    return null;
  }
}

export function writeCursor(cursorPath: string, cursor: CcsAlignCursor): void {
  const dir = path.dirname(cursorPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${cursorPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, `${JSON.stringify(cursor, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, cursorPath);
  } catch (error) {
    try { unlinkSync(tmpPath); } catch { }
    throw error;
  }
}

export function isOriginalCacheWritable(originalCachePath: string | null | undefined): boolean {
  if (!originalCachePath) return false;
  try {
    if (existsSync(originalCachePath)) {
      accessSync(originalCachePath, constants.W_OK);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface LandObservationsInput {
  viewerId: string;
  observations: CcsAlignObservationInput[];
  dataRoot?: string;
  now?: Date;
  originalCachePath?: string | null;
}

export interface LandObservationsResult {
  appended: CcsAlignMiddleRecord[];
  dropped: number;
  cachePath: string;
}

export function landObservationsInMiddleCache(input: LandObservationsInput): LandObservationsResult {
  return landObservations(input, false);
}

function landObservations(input: LandObservationsInput, replaceExisting: boolean): LandObservationsResult {
  const dataRoot = input.dataRoot ?? DATA_DIR;
  const now = input.now ?? new Date();
  const cachePath = ccsAlignMiddleCachePath(dataRoot, input.viewerId);
  try {
    assertSafeMiddleCachePath(dataRoot, input.viewerId, cachePath);

    if (input.originalCachePath && !isOriginalCacheWritable(input.originalCachePath)) {
      logger.debug('AWARENESS', 'CCS Align original cache missing or not writable; append-only to seat file', {
        viewerId: input.viewerId,
        originalCachePath: input.originalCachePath,
      });
    }

    const marksPath = ccsAlignExcludeMarksPath(dataRoot, input.viewerId);
    const marksFile = readExcludeMarks(marksPath);
    const { excludedObsIds } = buildExcludeSet(marksFile.marks);

    const records = input.observations.map(obs => buildCcsAlignRecord(obs, now));
    const { appended, dropped } = appendMiddleCacheRecordsAtomic(cachePath, records, excludedObsIds, replaceExisting);
    if (appended.length > 0 || dropped > 0) {
      logger.debug('AWARENESS', 'CCS Align landed observations in middle cache', {
        viewerId: input.viewerId,
        appended: appended.length,
        dropped,
      });
    }
    return { appended, dropped, cachePath };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.warn('AWARENESS', 'CCS Align middle-cache write skipped', {
      viewerId: input.viewerId,
    }, err);
    return { appended: [], dropped: 0, cachePath };
  }
}

export function rebuildMiddleCache(input: LandObservationsInput): LandObservationsResult {
  return landObservations(input, true);
}
