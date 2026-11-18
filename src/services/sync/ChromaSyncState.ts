import { existsSync } from 'fs';
import { join } from 'path';
import { readJsonFileWithBom, writeJsonFileAtomic } from '../../shared/atomic-json.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { logger } from '../../utils/logger.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { usesBuiltInVectorSearch } from './native-vector/backend.js';

export type DocKind = 'observations' | 'summaries' | 'prompts';
export const CHROMA_RESTORE_MARKER = '.chroma-restore-pending';

type PendingIdsByKind = Partial<Record<DocKind, number[]>>;

export interface ProjectWatermarks {
  observations: number;
  summaries: number;
  prompts: number;
  pending?: PendingIdsByKind;
  fragmentReconciliation?: PendingIdsByKind;
  titleOnlyRequeued?: boolean;
  rebuildPending?: boolean;
}

const ZERO: ProjectWatermarks = { observations: 0, summaries: 0, prompts: 0 };

let stateFile: string | null = null;

function statePath(): string {
  stateFile ??= usesBuiltInVectorSearch(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }))
    ? 'vector-sync-state.json'
    : 'chroma-sync-state.json';
  return join(SettingsDefaultsManager.get('MEMINDEX_DATA_DIR'), stateFile);
}

let cache: Record<string, ProjectWatermarks> | null = null;

function createProjectMap(): Record<string, ProjectWatermarks> {
  // Directory names, including __proto__, must be own serializable keys.
  return Object.create(null);
}
let persistBlockedUntil = 0;

function normalizePendingIds(ids: unknown): number[] {
  if (!Array.isArray(ids)) {
    return [];
  }

  return [...new Set(
    ids.filter((id): id is number => Number.isInteger(id) && id > 0)
  )].sort((a, b) => a - b);
}

function normalizeProjectWatermarks(marks: Partial<ProjectWatermarks> | undefined): ProjectWatermarks {
  const pending = typeof marks?.pending === 'object' && marks?.pending !== null
    ? {
        observations: normalizePendingIds(marks?.pending?.observations),
        summaries: normalizePendingIds(marks?.pending?.summaries),
        prompts: normalizePendingIds(marks?.pending?.prompts),
      }
    : undefined;

  const normalized: ProjectWatermarks = {
    observations: Number.isInteger(marks?.observations) ? marks?.observations as number : 0,
    summaries: Number.isInteger(marks?.summaries) ? marks?.summaries as number : 0,
    prompts: Number.isInteger(marks?.prompts) ? marks?.prompts as number : 0,
  };

  if (pending && (pending.observations.length > 0 || pending.summaries.length > 0 || pending.prompts.length > 0)) {
    normalized.pending = pending;
  }

  if (marks?.fragmentReconciliation) {
    normalized.fragmentReconciliation = {
      observations: normalizePendingIds(marks.fragmentReconciliation.observations),
      summaries: normalizePendingIds(marks.fragmentReconciliation.summaries),
    };
  }

  if (marks?.titleOnlyRequeued === true) {
    normalized.titleOnlyRequeued = true;
  }

  if (marks?.rebuildPending === true) {
    normalized.rebuildPending = true;
  }

  return normalized;
}

function load(): Record<string, ProjectWatermarks> {
  if (cache) return cache;
  const path = statePath();
  if (!existsSync(path)) {
    cache = createProjectMap();
    return cache;
  }
  let parsed: Record<string, Partial<ProjectWatermarks>>;
  try {
    parsed = readJsonFileWithBom<Record<string, Partial<ProjectWatermarks>>>(path);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('checkpoint must be a project-watermark object');
    }
  } catch (error) {
    logger.warn('CHROMA_SYNC', 'Unreadable chroma-sync-state.json, treating as empty', {
      path
    }, error instanceof Error ? error : new Error(String(error)));
    cache = createProjectMap();
    return cache;
  }
  const normalized = createProjectMap();
  for (const [project, marks] of Object.entries(parsed)) {
    normalized[project] = normalizeProjectWatermarks(marks);
  }
  cache = normalized;
  return cache;
}

function persistOrThrow(): void {
  if (!cache) return;
  writeJsonFileAtomic(statePath(), cache);
}

function persist(): void {
  if (Date.now() < persistBlockedUntil) return;
  try {
    persistOrThrow();
    persistBlockedUntil = 0;
  } catch (error) {
    persistBlockedUntil = Date.now() + 5_000;
    logger.warn('CHROMA_SYNC', 'Could not save search progress; the next change will retry', {
      path: statePath(),
    }, error instanceof Error ? error : new Error(String(error)));
  }
}

export const ChromaSyncState = {
  resetForRestore(): void {
    cache = createProjectMap();
    persistOrThrow();
  },

  resetCacheForTests(): void {
    cache = null;
    stateFile = null;
    persistBlockedUntil = 0;
  },

  exists(): boolean {
    return existsSync(statePath());
  },

  get(project: string): ProjectWatermarks {
    const all = load();
    return normalizeProjectWatermarks(all[project] ?? ZERO);
  },

  getPending(project: string, kind: DocKind): number[] {
    return this.get(project).pending?.[kind] ?? [];
  },

  isTitleOnlyRequeued(project: string): boolean {
    return this.get(project).titleOnlyRequeued === true;
  },

  markTitleOnlyRequeued(project: string): void {
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    if (current.titleOnlyRequeued) return;
    current.titleOnlyRequeued = true;
    all[project] = current;
    persist();
  },

  markAllForRebuild(): void {
    const all = load();
    for (const project of Object.keys(all)) {
      all[project] = { ...normalizeProjectWatermarks(all[project]), rebuildPending: true };
    }
    persistOrThrow();
  },

  isRebuildPending(project: string): boolean {
    return this.get(project).rebuildPending === true;
  },

  resetForRebuild(project: string): void {
    const all = load();
    all[project] = { ...ZERO, rebuildPending: true };
    persist();
  },

  finishRebuild(project: string): void {
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    if (!current.rebuildPending) return;
    delete current.rebuildPending;
    all[project] = current;
    persist();
  },

  bump(project: string, kind: DocKind, id: number): void {
    if (!Number.isInteger(id) || id <= 0) return;
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    let changed = false;

    if (id > current[kind]) {
      current[kind] = id;
      changed = true;
    }

    const pending = current.pending?.[kind] ?? [];
    if (pending.includes(id)) {
      const filtered = pending.filter(pendingId => pendingId !== id);
      current.pending = current.pending ?? {};
      if (filtered.length === 0) {
        delete current.pending[kind];
      } else {
        current.pending[kind] = filtered;
      }
      if (current.pending && Object.keys(current.pending).length === 0) {
        delete current.pending;
      }
      changed = true;
    }

    if (!changed) return;
    all[project] = current;
    persist();
  },

  replace(project: string, marks: ProjectWatermarks): void {
    const all = load();
    all[project] = normalizeProjectWatermarks(marks);
    persist();
  },

  markPending(project: string, kind: DocKind, ids: number[]): void {
    const normalizedIds = normalizePendingIds(ids);
    if (normalizedIds.length === 0) return;

    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    const existing = current.pending?.[kind] ?? [];
    const merged = [...new Set([...existing, ...normalizedIds])].sort((a, b) => a - b);
    if (merged.length === existing.length && merged.every((id, index) => id === existing[index])) {
      persistOrThrow();
      return;
    }

    current.pending = current.pending ?? {};
    current.pending[kind] = merged;
    all[project] = current;
    persistOrThrow();
  },

  markFragmentReconciliation(project: string, kind: DocKind, id: number): void {
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    current.pending = current.pending ?? {};
    current.pending[kind] = normalizePendingIds([...(current.pending[kind] ?? []), id]);
    current.fragmentReconciliation = current.fragmentReconciliation ?? {};
    current.fragmentReconciliation[kind] = normalizePendingIds([...(current.fragmentReconciliation[kind] ?? []), id]);
    all[project] = current;
    persistOrThrow();
  },

  needsFragmentReconciliation(project: string, kind: DocKind, id: number): boolean {
    return this.get(project).fragmentReconciliation?.[kind]?.includes(id) ?? false;
  },

  clearFragmentReconciliation(project: string, kind: DocKind, id: number): void {
    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    if (!current.fragmentReconciliation?.[kind]?.includes(id)) return;
    current.fragmentReconciliation[kind] = current.fragmentReconciliation[kind]!.filter(value => value !== id);
    all[project] = current;
    persist();
  },

  clearPending(project: string, kind: DocKind, ids: number[]): void {
    const normalizedIds = normalizePendingIds(ids);
    if (normalizedIds.length === 0) return;

    const all = load();
    const current = normalizeProjectWatermarks(all[project] ?? ZERO);
    const existing = current.pending?.[kind] ?? [];
    if (existing.length === 0) return;

    const toRemove = new Set(normalizedIds);
    const filtered = existing.filter(id => !toRemove.has(id));
    if (filtered.length === existing.length) return;

    current.pending = current.pending ?? {};
    if (filtered.length === 0) {
      delete current.pending[kind];
    } else {
      current.pending[kind] = filtered;
    }
    if (current.pending && Object.keys(current.pending).length === 0) {
      delete current.pending;
    }
    all[project] = current;
    persist();
  }
};
