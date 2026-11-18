import React, { useRef, useEffect } from 'react';
import { FeedItem } from '../types';
import type { DeletableItemType } from '../utils/feed-deletion';
import { ObservationCard } from './ObservationCard';
import { SummaryCard } from './SummaryCard';
import { PromptCard } from './PromptCard';
import { ScrollToTop } from './ScrollToTop';
import { UI } from '../constants/ui';

interface FeedProps {
  items: FeedItem[];
  header?: React.ReactNode;
  onLoadMore: () => void;
  onDeleted: (itemType: DeletableItemType, id: number) => void;
  isLoading: boolean;
  hasMore: boolean;
  offsetCapReachedAt?: number | null;
  loadError?: string | null;
}

export function Feed({ items, header, onLoadMore, onDeleted, isLoading, hasMore, offsetCapReachedAt, loadError }: FeedProps) {
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const onLoadMoreRef = useRef(onLoadMore);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    const element = loadMoreRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const first = entries[0];
        if (first.isIntersecting && first.target.isConnected && hasMore && !isLoading && !loadError) {
          onLoadMoreRef.current?.();
        }
      },
      { threshold: UI.LOAD_MORE_THRESHOLD }
    );

    observer.observe(element);

    return () => {
      if (element) {
        observer.unobserve(element);
      }
      observer.disconnect();
    };
  }, [hasMore, isLoading, loadError]);

  return (
    <div className="feed" ref={feedRef}>
      <ScrollToTop targetRef={feedRef} />
      <div className="feed-content">
        {header}
        {items.map(item => {
          const key = `${item.itemType}-${item.id}`;
          if (item.itemType === 'observation') {
            return <ObservationCard key={key} observation={item} onDeleted={onDeleted} />;
          } else if (item.itemType === 'summary') {
            return <SummaryCard key={key} summary={item} onDeleted={onDeleted} />;
          } else {
            return <PromptCard key={key} prompt={item} />;
          }
        })}
        {items.length === 0 && !isLoading && (
          <div style={{ textAlign: 'center', padding: '40px', color: 'var(--color-text-muted)' }}>
            No items to display
          </div>
        )}
        {isLoading && (
          <div style={{ textAlign: 'center', padding: '20px', color: 'var(--color-text-muted)' }}>
            <div className="spinner" style={{ display: 'inline-block', marginRight: '10px' }}></div>
            Loading more...
          </div>
        )}
        {loadError && !isLoading && (
          <div role="alert" style={{ textAlign: 'center', padding: '20px' }}>
            <p>{loadError}</p>
            <button onClick={onLoadMore}>Retry</button>
          </div>
        )}
        {hasMore && !isLoading && !loadError && (
          <div ref={loadMoreRef} style={{ height: '20px', margin: '10px 0' }} />
        )}
        {!hasMore && items.length > 0 && (
          <div style={{ textAlign: 'center', padding: '20px', color: 'var(--color-text-muted)', fontSize: '14px' }}>
            {offsetCapReachedAt ? `This list stops at the newest ${offsetCapReachedAt.toLocaleString()} items. Use filters to find older memories.` : 'No more items to load'}
          </div>
        )}
      </div>
    </div>
  );
}
