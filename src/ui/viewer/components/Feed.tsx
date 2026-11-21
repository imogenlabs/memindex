import React, { useRef, useEffect, useState } from 'react';
import { FeedItem } from '../types';
import type { DeletableItemType } from '../utils/feed-deletion';
import { ObservationCard } from './ObservationCard';
import { SummaryCard } from './SummaryCard';
import { PromptCard } from './PromptCard';
import { ScrollToTop } from './ScrollToTop';
import { UI } from '../constants/ui';
import { WindowedFeed, feedItemKey } from './WindowedFeed';
import type { ObservationViewMode } from './ObservationCard';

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
  const [observationModes, setObservationModes] = useState<Record<string, ObservationViewMode>>({});
  const [expandedPrompts, setExpandedPrompts] = useState<Record<string, boolean>>({});
  const onLoadMoreRef = useRef(onLoadMore);

  useEffect(() => {
    const keys = new Set(items.map(feedItemKey));
    setObservationModes(previous => {
      const kept = Object.fromEntries(Object.entries(previous).filter(([key]) => keys.has(key)));
      return Object.keys(kept).length === Object.keys(previous).length ? previous : kept;
    });
    setExpandedPrompts(previous => {
      const kept = Object.fromEntries(Object.entries(previous).filter(([key]) => keys.has(key)));
      return Object.keys(kept).length === Object.keys(previous).length ? previous : kept;
    });
  }, [items]);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    const element = loadMoreRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      (entries) => {
        // Chrome can deliver several crossings for this sentinel in one batch.
        const latest = entries.at(-1);
        if (latest?.isIntersecting && latest.target.isConnected && hasMore && !isLoading && !loadError) {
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
    <main className="feed" ref={feedRef} aria-label="Memory timeline" style={{ overflowAnchor: 'none' }}>
      <ScrollToTop targetRef={feedRef} />
      <div className="feed-content">
        {header}
        <WindowedFeed items={items} scrollRef={feedRef} renderItem={item => {
          const key = feedItemKey(item);
          if (item.itemType === 'observation') {
            return <ObservationCard observation={item} onDeleted={onDeleted} viewMode={observationModes[key] ?? 'summary'} onViewModeChange={mode => setObservationModes(previous => ({ ...previous, [key]: mode }))} />;
          } else if (item.itemType === 'summary') {
            return <SummaryCard summary={item} onDeleted={onDeleted} />;
          } else {
            return <PromptCard prompt={item} expanded={expandedPrompts[key] ?? false} onExpandedChange={expanded => setExpandedPrompts(previous => ({ ...previous, [key]: expanded }))} />;
          }
        }} />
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
    </main>
  );
}
