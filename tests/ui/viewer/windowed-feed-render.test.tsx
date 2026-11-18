import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FEED_WINDOW_THRESHOLD, WindowedFeed, feedItemKey } from '../../../src/ui/viewer/components/WindowedFeed.js';
import type { FeedItem } from '../../../src/ui/viewer/types.js';

// Scrolling, measuring and focus are covered in Chrome by feed-window.browser.test.ts.
// This checks the first render: which cards mount and how the list describes itself.
const observation = (id: number): FeedItem => ({
  itemType: 'observation', id, project: 'fixture', platform_source: 'claude', type: 'discovery',
  title: `Observation ${id}`, subtitle: '', narrative: '', facts: '[]', concepts: '[]',
  files_read: '[]', files_modified: '[]', created_at_epoch: 1_793_800_000_000 - id,
} as unknown as FeedItem);

function render(count: number): string {
  const items = Array.from({ length: count }, (_, index) => observation(index + 1));
  const scrollRef = { current: null };
  return renderToStaticMarkup(
    <WindowedFeed items={items} scrollRef={scrollRef} renderItem={item => <span>{`card-${item.id}`}</span>} />,
  );
}

const mountedCards = (html: string) => (html.match(/data-feed-key="/g) ?? []).length;

describe('WindowedFeed first render', () => {
  it('names each item by its type and id', () => {
    expect(feedItemKey(observation(7))).toBe('observation-7');
  });

  it('mounts every card while the list is at or under the threshold', () => {
    const html = render(FEED_WINDOW_THRESHOLD);
    expect(html).toContain('data-windowed="false"');
    expect(mountedCards(html)).toBe(FEED_WINDOW_THRESHOLD);
    expect(html).toContain(`aria-setsize="${FEED_WINDOW_THRESHOLD}"`);
    expect(html).not.toContain('aria-hidden="true"');
  });

  it('mounts only the first screen of a long list and keeps its full height in a spacer', () => {
    const count = FEED_WINDOW_THRESHOLD + 100;
    const html = render(count);
    expect(html).toContain('data-windowed="true"');
    expect(html).toContain('role="list"');
    expect(html).toContain('aria-label="Loaded memories"');
    const mounted = mountedCards(html);
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(20);
    expect(html).toContain('card-1<');
    expect(html).not.toContain(`card-${count}<`);
    expect(html).toContain('aria-posinset="1"');
    expect(html).toContain(`aria-setsize="${count}"`);
    // Everything after the mounted cards is one spacer, so the scrollbar reflects the whole list.
    expect(html).toMatch(/<div aria-hidden="true" style="height:\d+px"><\/div><\/div>$/);
  });
});
