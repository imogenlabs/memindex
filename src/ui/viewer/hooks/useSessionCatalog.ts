import { useState, useCallback, useRef } from 'react';
import type { SessionCatalogEntry } from '../types';
import { API_ENDPOINTS } from '../constants/api';
import {
  catalogEntryRef,
  emptyCatalogJournal,
  mergeCatalogPage,
  sameSession,
  sessionKey,
  type CatalogJournal,
  type SessionRef,
} from '../utils/sessions';
import type { LiveSessionItem } from './useSSE';

export const SESSION_CATALOG_PAGE_SIZE = 100;

export function useSessionCatalog() {
  const [sessions, setSessions] = useState<SessionCatalogEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [offsetCapReachedAt, setOffsetCapReachedAt] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const projectRef = useRef('');
  const offsetRef = useRef(0);
  const failedModeRef = useRef<'replace' | 'append'>('replace');
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const journalRef = useRef<CatalogJournal>(emptyCatalogJournal());

  const fetchPage = useCallback(async (project: string, mode: 'replace' | 'append') => {
    const requestSeq = ++requestSeqRef.current;
    const offset = mode === 'replace' ? 0 : offsetRef.current;
    if (!inFlightRef.current || projectRef.current !== project) {
      journalRef.current = emptyCatalogJournal();
    }
    projectRef.current = project;
    inFlightRef.current = true;
    setIsLoading(true);
    setLoadError(null);
    const params = new URLSearchParams({ offset: String(offset), limit: String(SESSION_CATALOG_PAGE_SIZE) });
    if (project) params.append('project', project);
    try {
      for (;;) {
        const response = await fetch(`${API_ENDPOINTS.SESSIONS}?${params}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as { sessions: SessionCatalogEntry[]; hasMore?: boolean; offsetCapReached?: boolean; maxOffset?: number };
        if (requestSeq !== requestSeqRef.current) return;
        const journal = journalRef.current;
        const deletedFromPage = data.sessions.filter(entry => journal.removed.has(sessionKey(catalogEntryRef(entry)))).length;
        const pageAdvance = data.sessions.length - deletedFromPage;
        offsetRef.current = mode === 'replace' ? pageAdvance : offsetRef.current + pageAdvance;
        setHasMore(data.hasMore === true);
        setOffsetCapReachedAt(data.offsetCapReached && typeof data.maxOffset === 'number' ? data.maxOffset : null);
        setSessions(prev => mergeCatalogPage(prev, data.sessions, journal, mode));
        if (mode !== 'replace' || (journal.decreased.size === 0 && journal.recreated.size === 0)) break;
        journalRef.current = {
          ...emptyCatalogJournal(),
          added: journal.added.filter(entry => !journal.removed.has(sessionKey(catalogEntryRef(entry)))),
          removed: new Set(journal.removed),
        };
      }
    } catch (error) {
      if (requestSeq === requestSeqRef.current) {
        failedModeRef.current = mode;
        setLoadError(`Could not load sessions: ${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      if (requestSeq === requestSeqRef.current) {
        journalRef.current = emptyCatalogJournal();
        inFlightRef.current = false;
        setIsLoading(false);
      }
    }
  }, []);

  const refresh = useCallback((project: string) => fetchPage(project, 'replace'), [fetchPage]);

  const loadMore = useCallback(async () => {
    if (inFlightRef.current || (!hasMore && !loadError)) return;
    await fetchPage(projectRef.current, loadError ? failedModeRef.current : 'append');
  }, [fetchPage, hasMore, loadError]);

  const touch = useCallback((item: LiveSessionItem) => {
    const key = sessionKey(item.session);
    if (journalRef.current.removed.delete(key)) {
      journalRef.current.recreated.add(key);
    }
    journalRef.current.touched.add(key);
    setSessions(prev => {
      const index = prev.findIndex(entry => sameSession(catalogEntryRef(entry), item.session));
      if (index === -1) {
        if (projectRef.current && item.project !== projectRef.current) return prev;
        const entry: SessionCatalogEntry = {
          content_session_id: item.session.contentSessionId,
          project: item.project,
          platform_source: item.session.platformSource,
          custom_title: null,
          started_at_epoch: item.createdAtEpoch,
          item_count: 1,
        };
        journalRef.current.added.push(entry);
        return [entry, ...prev];
      }
      const next = [...prev];
      next[index] = { ...next[index], item_count: next[index].item_count + 1 };
      return next;
    });
  }, []);

  const noteItemRemoved = useCallback((session: SessionRef) => {
    const key = sessionKey(session);
    journalRef.current.touched.add(key);
    journalRef.current.decreased.add(key);
    setSessions(prev => prev.map(entry => sameSession(catalogEntryRef(entry), session)
      ? { ...entry, item_count: Math.max(0, entry.item_count - 1) }
      : entry));
  }, []);

  const remove = useCallback((session: SessionRef) => {
    const key = sessionKey(session);
    journalRef.current.removed.add(key);
    journalRef.current.recreated.delete(key);
    if (sessionsRef.current.some(entry => sameSession(catalogEntryRef(entry), session))) {
      offsetRef.current = Math.max(0, offsetRef.current - 1);
    }
    setSessions(prev => prev.filter(entry => !sameSession(catalogEntryRef(entry), session)));
  }, []);

  return { sessions, isLoading, hasMore, offsetCapReachedAt, loadError, refresh, loadMore, touch, noteItemRemoved, remove };
}
