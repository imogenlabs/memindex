import type { SessionCatalogEntry, StreamEvent } from '../types';
import { API_ENDPOINTS } from '../constants/api';
import { viewerWriteHeaders } from './worker-auth';

export interface SessionRef {
  platformSource: string;
  contentSessionId: string;
}

export function sessionKey(ref: SessionRef): string {
  return `${ref.platformSource}/${ref.contentSessionId}`;
}

export function sameSession(a: SessionRef | null | undefined, b: SessionRef | null | undefined): boolean {
  return !!a && !!b && a.platformSource === b.platformSource && a.contentSessionId === b.contentSessionId;
}

export function catalogEntryRef(entry: SessionCatalogEntry): SessionRef {
  return { platformSource: entry.platform_source, contentSessionId: entry.content_session_id };
}

export interface SessionScopedRow {
  content_session_id?: string | null;
  session_id?: string | null;
  platform_source?: string | null;
}

/**
 * A feed row belongs to a project filter when it was captured there or was
 * merged into it (worktree adoption, `project merge`). The worker's
 * `?project=` pagination returns both, so the client filter must keep both.
 */
export function rowInProject(row: { project: string; merged_into_project?: string | null }, project: string): boolean {
  // Same rule as the worker's `COLLATE NOCASE` project match, which folds ASCII letters only.
  const foldAscii = (value: string) => value.replace(/[A-Z]/g, char => char.toLowerCase());
  const wanted = foldAscii(project);
  return foldAscii(row.project) === wanted
    || (row.merged_into_project != null && foldAscii(row.merged_into_project) === wanted);
}

export function sessionRefOf(row: SessionScopedRow): SessionRef | null {
  const contentSessionId = row.content_session_id ?? row.session_id;
  if (!contentSessionId) return null;
  return { platformSource: row.platform_source || 'claude', contentSessionId };
}

export type ViewRoute =
  | { view: 'timeline' }
  | { view: 'sessions' }
  | { view: 'savings' }
  | { view: 'session'; session: SessionRef };

const SESSIONS_HASH = '#/sessions';
const SAVINGS_HASH = '#/savings';

export function savingsHash(): string {
  return SAVINGS_HASH;
}

export function sessionsHash(): string {
  return SESSIONS_HASH;
}

export function sessionHash(ref: SessionRef): string {
  return `${SESSIONS_HASH}/${encodeURIComponent(ref.platformSource)}/${encodeURIComponent(ref.contentSessionId)}`;
}

export function parseViewRoute(hash: string): ViewRoute {
  if (hash === SESSIONS_HASH) return { view: 'sessions' };
  if (hash === SAVINGS_HASH) return { view: 'savings' };
  if (!hash.startsWith(`${SESSIONS_HASH}/`)) return { view: 'timeline' };
  const parts = hash.slice(SESSIONS_HASH.length + 1).split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { view: 'sessions' };
  try {
    return {
      view: 'session',
      session: { platformSource: decodeURIComponent(parts[0]), contentSessionId: decodeURIComponent(parts[1]) },
    };
  } catch {
    return { view: 'sessions' };
  }
}

export function describeSessionDeleteFailure(status: number): string {
  if (status === 409) {
    return 'Not deleted: this session is still running, or holds memories synced from another device (delete those there).';
  }
  if (status === 503) {
    return 'Not deleted: cloud sync is unavailable, so the delete could not be recorded for your other devices. Try again once sync reconnects.';
  }
  if (status === 404) {
    return 'Not deleted: this session is already gone.';
  }
  return `Not deleted: the worker answered HTTP ${status}.`;
}

export async function deleteSession(ref: SessionRef, fetchImpl: typeof fetch = fetch): Promise<void> {
  const url = `${API_ENDPOINTS.SESSIONS}/${encodeURIComponent(ref.platformSource)}/${encodeURIComponent(ref.contentSessionId)}`;
  const response = await fetchImpl(url, { method: 'DELETE', headers: viewerWriteHeaders() }).catch(() => {
    throw new Error('Not deleted: the memindex worker could not be reached.');
  });
  if (!response.ok) {
    throw new Error(describeSessionDeleteFailure(response.status));
  }
}

export function sessionDeletedTarget(event: StreamEvent): SessionRef | null {
  if (event.type !== 'session_deleted') return null;
  if (typeof event.platformSource !== 'string' || !event.platformSource) return null;
  if (typeof event.contentSessionId !== 'string' || !event.contentSessionId) return null;
  return { platformSource: event.platformSource, contentSessionId: event.contentSessionId };
}

export function removeSessionRows<T extends SessionScopedRow>(rows: T[], ref: SessionRef): { rows: T[]; removedCount: number } {
  const remaining = rows.filter(row => !sameSession(sessionRefOf(row), ref));
  return { rows: remaining, removedCount: rows.length - remaining.length };
}

export interface CatalogJournal {
  added: SessionCatalogEntry[];
  touched: Set<string>;
  decreased: Set<string>;
  recreated: Set<string>;
  removed: Set<string>;
}

export function emptyCatalogJournal(): CatalogJournal {
  return { added: [], touched: new Set(), decreased: new Set(), recreated: new Set(), removed: new Set() };
}

export function mergeCatalogPage(
  current: SessionCatalogEntry[],
  page: SessionCatalogEntry[],
  journal: CatalogJournal,
  mode: 'replace' | 'append',
): SessionCatalogEntry[] {
  const keyOf = (entry: SessionCatalogEntry) => sessionKey(catalogEntryRef(entry));
  const currentByKey = new Map(current.map(entry => [keyOf(entry), entry]));
  const preserveLiveCount = (entry: SessionCatalogEntry): SessionCatalogEntry => {
    const key = keyOf(entry);
    const live = journal.touched.has(key) ? currentByKey.get(key) : undefined;
    if (live && journal.recreated.has(key)) return live;
    return live && (journal.decreased.has(key) || live.item_count > entry.item_count)
      ? { ...entry, item_count: live.item_count }
      : entry;
  };
  let combined: SessionCatalogEntry[];
  if (mode === 'replace') {
    const pageKeys = new Set(page.map(keyOf));
    combined = [
      ...journal.added.filter(entry => !pageKeys.has(keyOf(entry)))
        .map(entry => currentByKey.get(keyOf(entry)) ?? entry).map(preserveLiveCount),
      ...page.map(preserveLiveCount),
    ];
  } else {
    combined = [...current, ...page];
  }
  const seen = new Set<string>();
  return combined.filter(entry => {
    const key = keyOf(entry);
    if (seen.has(key) || journal.removed.has(key)) return false;
    seen.add(key);
    return true;
  });
}
