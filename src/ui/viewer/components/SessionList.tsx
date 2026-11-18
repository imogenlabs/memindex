import React, { useEffect, useRef } from 'react';
import { SessionCatalogEntry } from '../types';
import { SessionCard } from './SessionCard';
import { catalogEntryRef, sessionKey, type SessionRef } from '../utils/sessions';
import { UI } from '../constants/ui';

interface SessionListProps {
  header: React.ReactNode;
  sessions: SessionCatalogEntry[];
  isLoading: boolean;
  hasMore: boolean;
  offsetCapReachedAt?: number | null;
  loadError: string | null;
  onOpen: (session: SessionRef) => void;
  onDelete: (session: SessionRef) => Promise<void>;
  onLoadMore: () => void;
  onRefreshLatest?: () => void;
}

export function SessionList({ header, sessions, isLoading, hasMore, offsetCapReachedAt, loadError, onOpen, onDelete, onLoadMore, onRefreshLatest }: SessionListProps) {
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const onLoadMoreRef = useRef(onLoadMore);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    const element = loadMoreRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && entries[0].target.isConnected && hasMore && !isLoading && !loadError) {
          onLoadMoreRef.current?.();
        }
      },
      { threshold: UI.LOAD_MORE_THRESHOLD }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasMore, isLoading, loadError]);

  return (
    <div className="session-list">
      <div className="session-list-content">
        {header}
        {loadError && <div className="card-delete-error" role="alert">
          {loadError}
          {!isLoading && <button onClick={onLoadMore}>Retry</button>}
          {!isLoading && onRefreshLatest && <button onClick={onRefreshLatest}>Refresh latest sessions</button>}
        </div>}
        {sessions.map(session => {
          const ref = catalogEntryRef(session);
          return (
            <SessionCard
              key={sessionKey(ref)}
              session={session}
              onOpen={() => onOpen(ref)}
              onDelete={() => onDelete(ref)}
            />
          );
        })}
        {sessions.length === 0 && !loadError && (
          <div className="session-list-empty">
            {isLoading ? 'Loading sessions…' : 'No sessions to display'}
          </div>
        )}
        {isLoading && sessions.length > 0 && (
          <div className="session-list-empty">Loading older sessions…</div>
        )}
        {offsetCapReachedAt && !hasMore && !isLoading && (
          <p style={{ textAlign: 'center', color: 'var(--color-text-muted)' }}>
            This list stops at the newest {offsetCapReachedAt.toLocaleString()} sessions. Use filters to find older sessions.
          </p>
        )}
        {hasMore && !isLoading && !loadError && sessions.length > 0 && (
          <div ref={loadMoreRef} style={{ height: '20px', margin: '10px 0' }} />
        )}
      </div>
    </div>
  );
}
