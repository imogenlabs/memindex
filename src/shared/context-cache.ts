import { createHash, randomBytes } from 'crypto';
import { existsSync, readdirSync, readFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { resolveDataDir } from './paths.js';
import { readJsonFileWithBom, writeJsonFileAtomic } from './atomic-json.js';
import { formatHeaderDateTime } from './timeline-formatting.js';
import { describeDuration } from './observer-health.js';
import { logger } from '../utils/logger.js';
import { workerData } from 'node:worker_threads';
import { currentContextFreshness } from './context-freshness.js';

export const CONTEXT_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const PLACEHOLDER_NONCE_PATTERN = /^[0-9a-f]{12}$/;
const inheritedNonce: unknown = workerData && typeof workerData === 'object' ? workerData.contextPlaceholderNonce : undefined;
if (inheritedNonce !== undefined && (typeof inheritedNonce !== 'string' || !PLACEHOLDER_NONCE_PATTERN.test(inheritedNonce))) {
  throw new Error('Invalid inherited context placeholder nonce');
}
export const CONTEXT_PLACEHOLDER_NONCE = typeof inheritedNonce === 'string' ? inheritedNonce : randomBytes(6).toString('hex');

function headerTimePlaceholderFor(nonce: string): string {
  return `⟦MEMINDEX_NOW_HEADER:${nonce}⟧`;
}

export const CONTEXT_HEADER_TIME_PLACEHOLDER = headerTimePlaceholderFor(CONTEXT_PLACEHOLDER_NONCE);

function sourcePlaceholderFor(nonce: string): string {
  return `⟦MEMINDEX_SOURCE:${nonce}⟧`;
}

export const CONTEXT_SOURCE_PLACEHOLDER = sourcePlaceholderFor(CONTEXT_PLACEHOLDER_NONCE);

export const HEADER_TIME_MAX_FILLED_CHARS = 40;

export const HEADER_TIME_EXPANSION_RESERVE_CHARS =
  Math.max(0, HEADER_TIME_MAX_FILLED_CHARS - CONTEXT_HEADER_TIME_PLACEHOLDER.length);

const RELATIVE_TIME_EPOCH_DIGITS = 13;

export function relativeTimePlaceholder(epochMs: number): string {
  const wholeEpochMs = Math.max(0, Math.trunc(epochMs));
  return `⟦MEMINDEX_AGO:${CONTEXT_PLACEHOLDER_NONCE}:${String(wholeEpochMs).padStart(RELATIVE_TIME_EPOCH_DIGITS, '0')}⟧`;
}

export function fillContextPlaceholders(
  body: string,
  nowEpochMs: number,
  placeholderNonce: string = CONTEXT_PLACEHOLDER_NONCE,
  source: string = 'startup',
): string {
  if (!PLACEHOLDER_NONCE_PATTERN.test(placeholderNonce)) {
    throw new Error(`Invalid context placeholder nonce: ${JSON.stringify(placeholderNonce)}`);
  }
  const headerTime = formatHeaderDateTime(new Date(nowEpochMs));
  const relativeTimePattern = new RegExp(`⟦MEMINDEX_AGO:${placeholderNonce}:(\\d{${RELATIVE_TIME_EPOCH_DIGITS}})⟧`, 'g');
  return body
    .replaceAll(headerTimePlaceholderFor(placeholderNonce), () => headerTime)
    .replaceAll(sourcePlaceholderFor(placeholderNonce), () => source)
    .replace(relativeTimePattern, (_match, epochDigits: string) =>
      describeDuration(nowEpochMs - Number(epochDigits)));
}

export interface ContextCacheKeys {
  projects: string[];
  platformSource: string;
  colors: boolean;
  cwd?: string;
  branch?: string;
  /** Merge-state token of the checkout: when it moves, pins may need promoting, so the cached panel is stale. */
  facts?: string;
}

export const ALL_PLATFORM_SOURCES_CACHE_KEY = 'all';

export function contextCacheKeys(
  projects: string[],
  platformSource: string | undefined,
  colors: boolean,
  cwd?: string,
  branch?: string | null,
  facts?: string | null,
): ContextCacheKeys {
  return {
    projects: projects.filter(project => project.trim().length > 0),
    platformSource: platformSource || ALL_PLATFORM_SOURCES_CACHE_KEY,
    colors,
    ...(colors && cwd ? { cwd } : {}),
    ...(branch ? { branch } : {}),
    ...(facts ? { facts } : {}),
  };
}

export function contextCacheDir(): string {
  return join(resolveDataDir(), 'state', 'context-cache');
}

function contextProjectCatalogPath(): string {
  return join(contextCacheDir(), 'project-catalog.json');
}

function normalizedProjectCatalog(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every(project => typeof project === 'string' && project.trim().length > 0)) return null;
  return [...new Set(value as string[])].sort();
}

/** Names only: this list cannot establish whether a checkout path is excluded. */
export function readContextProjectCatalog(): string[] | null {
  const filePath = contextProjectCatalogPath();
  if (!existsSync(filePath)) return null;
  try {
    const projects = normalizedProjectCatalog(readJsonFileWithBom<unknown>(filePath));
    if (projects) return projects;
    logger.warn('HOOK', 'Stored SessionStart project catalog malformed; asking the worker', { filePath });
  } catch (error) {
    logger.warn('HOOK', 'Stored SessionStart project catalog unreadable; asking the worker', { filePath },
      error instanceof Error ? error : new Error(String(error)));
  }
  return null;
}

export function saveContextProjectCatalog(projects: string[]): void {
  const sorted = normalizedProjectCatalog(projects);
  if (!sorted || JSON.stringify(readContextProjectCatalog()) === JSON.stringify(sorted)) return;
  try {
    writeJsonFileAtomic(contextProjectCatalogPath(), sorted, { mode: 0o600 });
  } catch (error) {
    // The next SessionStart can still ask the live catalog.
    logger.warn('HOOK', 'Could not save the SessionStart project catalog', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** A new project must not stay hidden behind a cached variant of an older list. */
export function refreshContextProjectCatalog(touchedProjects: string[] | 'all', listProjects: () => string[]): void {
  const stored = readContextProjectCatalog();
  if (!stored) return;
  if (touchedProjects !== 'all' && touchedProjects.every(project => stored.includes(project))) return;
  saveContextProjectCatalog(listProjects());
}

export function contextCacheVariantId(keys: ContextCacheKeys): string {
  return createHash('sha256')
    .update(JSON.stringify([keys.projects, keys.platformSource, keys.colors, ...(keys.colors && keys.cwd ? [keys.cwd] : []), ...(keys.branch ? [`branch:${keys.branch}`] : []), ...(keys.facts ? [`facts:${keys.facts}`] : [])]))
    .digest('hex');
}

export function contextCacheFilePath(keys: ContextCacheKeys): string {
  return join(contextCacheDir(), `${contextCacheVariantId(keys)}.json`);
}

export interface CachedContextFile {
  body: string;
  renderedAtEpochMs: number;
  keys: ContextCacheKeys;
  placeholderNonce: string;
  freshness?: string;
}

/** `freshness` is what the render started from; omit it only when nothing could have changed since. */
export function writeContextCache(keys: ContextCacheKeys, body: string, renderedAtEpochMs: number, freshness?: string): void {
  const file: CachedContextFile = {
    body,
    renderedAtEpochMs,
    keys,
    placeholderNonce: CONTEXT_PLACEHOLDER_NONCE,
    freshness: freshness ?? currentContextFreshness(keys.projects),
  };
  writeJsonFileAtomic(contextCacheFilePath(keys), file, { mode: 0o600 });
}

export function removeContextCache(keys: ContextCacheKeys): void {
  const filePath = contextCacheFilePath(keys);
  if (existsSync(filePath)) unlinkSync(filePath);
}

export function readContextCache(keys: ContextCacheKeys, nowEpochMs: number, freshness?: string): CachedContextFile | null {
  const filePath = contextCacheFilePath(keys);
  if (!existsSync(filePath)) return null;
  let parsed: Partial<CachedContextFile>;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<CachedContextFile>;
  } catch (error) {
    logger.warn('HOOK', 'Context cache file unreadable; using the live path', { filePath },
      error instanceof Error ? error : new Error(String(error)));
    return null;
  }
  if (typeof parsed.body !== 'string' || typeof parsed.renderedAtEpochMs !== 'number' || !parsed.keys
    || typeof parsed.placeholderNonce !== 'string' || !PLACEHOLDER_NONCE_PATTERN.test(parsed.placeholderNonce)) {
    logger.warn('HOOK', 'Context cache file malformed; using the live path', { filePath });
    return null;
  }
  if (nowEpochMs - parsed.renderedAtEpochMs > CONTEXT_CACHE_MAX_AGE_MS) {
    logger.debug('HOOK', 'Context cache older than the staleness limit; using the live path', {
      filePath,
      renderedAtEpochMs: parsed.renderedAtEpochMs,
    });
    return null;
  }
  if (parsed.freshness !== (freshness ?? currentContextFreshness(keys.projects))) {
    logger.debug('HOOK', 'Context cache rendered before the settings or notes changed; using the live path', { filePath });
    return null;
  }
  if (contextCacheVariantId(parsed.keys) !== contextCacheVariantId(keys)) {
    logger.warn('HOOK', 'Context cache file written for other keys; using the live path', { filePath });
    return null;
  }
  return parsed as CachedContextFile;
}

export function listContextCacheFiles(): string[] {
  const dir = contextCacheDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => /^[0-9a-f]{64}\.json$/.test(name));
}
