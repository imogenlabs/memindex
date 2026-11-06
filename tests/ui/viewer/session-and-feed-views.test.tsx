import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CategoryFilter } from '../../../src/ui/viewer/components/CategoryFilter.js';
import { Feed } from '../../../src/ui/viewer/components/Feed.js';
import { ScrollToTop } from '../../../src/ui/viewer/components/ScrollToTop.js';
import { SessionCard } from '../../../src/ui/viewer/components/SessionCard.js';
import { SessionCardMenu } from '../../../src/ui/viewer/components/SessionCardMenu.js';
import { SessionDetailPage } from '../../../src/ui/viewer/components/SessionDetailPage.js';
import { SessionList } from '../../../src/ui/viewer/components/SessionList.js';
import { ViewTabs, type ViewTab } from '../../../src/ui/viewer/components/ViewTabs.js';
import type { FeedItem, SessionCatalogEntry } from '../../../src/ui/viewer/types.js';
import { screenText } from '../../helpers/viewer-render.js';

const session: SessionCatalogEntry = {
  content_session_id: 'sess-auth-42', project: 'billing-api', platform_source: 'claude',
  custom_title: null, started_at_epoch: Date.UTC(2026, 9, 20, 9, 30), item_count: 3,
};
const ref = { platformSource: 'claude', contentSessionId: 'sess-auth-42' };
const observation = {
  itemType: 'observation', id: 11, memory_session_id: 'm', content_session_id: 'sess-auth-42', project: 'billing-api',
  platform_source: 'claude', type: 'bugfix', title: 'Fixed the refund rounding', subtitle: 'Cents were truncated',
  narrative: null, text: null, facts: '[]', concepts: '[]', files_read: '[]', files_modified: '[]', prompt_number: 1,
  created_at: '', created_at_epoch: Date.UTC(2026, 9, 20, 9, 31),
} as FeedItem;
const summary = {
  itemType: 'summary', id: 12, session_id: 'sess-auth-42', project: 'billing-api', platform_source: 'claude',
  request: 'Make refunds exact', completed: 'Refunds now round half up', created_at_epoch: Date.UTC(2026, 9, 20, 9, 40),
} as FeedItem;
const prompt = {
  itemType: 'prompt', id: 13, content_session_id: 'sess-auth-42', project: 'billing-api', platform_source: 'claude',
  prompt_number: 1, prompt_text: 'Why are refunds off by a cent?', created_at_epoch: Date.UTC(2026, 9, 20, 9, 29),
} as FeedItem;
const none = () => {};

describe('view tabs', () => {
  it('shows both tabs and marks the active one as pressed', () => {
    const html = renderToStaticMarkup(<ViewTabs active="sessions" onSelect={none} />);
    expect(screenText(<ViewTabs active="sessions" onSelect={none} />)).toBe('Timeline Sessions Savings');
    expect(html).toContain('aria-pressed="false">Timeline');
    expect(html).toContain('aria-pressed="true">Sessions');
  });

  it('reports which tab was clicked', () => {
    const picked: ViewTab[] = [];
    const nav = ViewTabs({ active: 'timeline', onSelect: tab => picked.push(tab) });
    for (const button of React.Children.toArray(nav.props.children) as React.ReactElement<{ onClick: () => void }>[]) button.props.onClick();
    expect(picked).toEqual(['timeline', 'sessions', 'savings']);
  });
});

describe('session card', () => {
  it('shows the project, session id, memory count, platform and start date', () => {
    const text = screenText(<SessionCard session={session} onOpen={none} onDelete={async () => {}} />);
    expect(text).toContain('billing-api sess-auth-42 3 memories');
    expect(text).toContain('claude');
    expect(text).toContain(new Date(session.started_at_epoch).toLocaleString());
  });

  it('prefers the custom title and says "1 memory" for a single item', () => {
    const text = screenText(<SessionCard session={{ ...session, custom_title: 'Refund rounding fix', item_count: 1 }} onOpen={none} onDelete={async () => {}} />);
    expect(text).toStartWith('Refund rounding fix sess-auth-42 1 memory');
  });

  it('offers Open and Delete in its menu, each closing the menu first', () => {
    const calls: string[] = [];
    expect(screenText(<SessionCardMenu onClose={none} onOpen={none} onDelete={none} />)).toBe('Open Delete');
    let menu: React.ReactElement<{ children: React.ReactElement<{ onClick: () => void }>[] }> | undefined;
    function Probe() {
      menu = SessionCardMenu({ onClose: () => calls.push('close'), onOpen: () => calls.push('open'), onDelete: () => calls.push('delete') }) as typeof menu;
      return null;
    }
    renderToStaticMarkup(<Probe />);
    for (const item of menu!.props.children) item.props.onClick();
    expect(calls).toEqual(['close', 'open', 'close', 'delete']);
  });
});

describe('session list', () => {
  const props = { header: <h2>Sessions</h2>, isLoading: false, hasMore: false, loadError: null, onOpen: none, onDelete: async () => {}, onLoadMore: none };

  it('lists each session under the header', () => {
    const text = screenText(<SessionList {...props} sessions={[session, { ...session, content_session_id: 'sess-2', project: 'web-app' }]} />);
    expect(text).toStartWith('Sessions billing-api sess-auth-42');
    expect(text).toContain('web-app sess-2');
    expect(text).not.toContain('No sessions to display');
  });

  it('says there are no sessions, or that they are loading, when the list is empty', () => {
    expect(screenText(<SessionList {...props} sessions={[]} />)).toBe('Sessions No sessions to display');
    expect(screenText(<SessionList {...props} sessions={[]} isLoading />)).toBe('Sessions Loading sessions…');
    expect(screenText(<SessionList {...props} sessions={[session]} isLoading hasMore />)).toContain('Loading older sessions…');
  });

  it('shows a load error with a Retry button, without it while still loading', () => {
    expect(screenText(<SessionList {...props} sessions={[]} loadError="Could not load sessions: HTTP 503" />))
      .toBe('Sessions Could not load sessions: HTTP 503 Retry');
    expect(screenText(<SessionList {...props} sessions={[]} isLoading loadError="Could not load sessions: HTTP 503" />))
      .toBe('Sessions Could not load sessions: HTTP 503');
  });
});

describe('category filter', () => {
  it('shows a chip per category present, in the fixed order, with the visible count', () => {
    const text = screenText(<CategoryFilter categoryCounts={{ bugfix: 2, prompt: 1, security_alert: 1 }} activeCategories={new Set(['bugfix'])}
      onToggle={none} filteredCount={2} totalCount={4} totalIsPartial={false} />);
    expect(text).toBe('Prompt (1) Bugfix (2) Security Alert (1) 2 of 4');
  });

  it('marks a partial total with a plus, and renders nothing when there is nothing to filter', () => {
    expect(screenText(<CategoryFilter categoryCounts={{ summary: 3 }} activeCategories={new Set()} onToggle={none}
      filteredCount={3} totalCount={3} totalIsPartial />)).toBe('Summary (3) 3 of 3+');
    expect(renderToStaticMarkup(<CategoryFilter categoryCounts={{}} activeCategories={new Set()} onToggle={none}
      filteredCount={0} totalCount={0} totalIsPartial={false} />)).toBe('');
  });
});

describe('feed', () => {
  const props = { onLoadMore: none, onDeleted: none, isLoading: false, hasMore: false };

  it('shows observations, summaries and prompts, then says there is nothing more', () => {
    const text = screenText(<Feed {...props} header={<p>Timeline</p>} items={[prompt, observation, summary]} />);
    expect(text).toStartWith('Timeline');
    for (const words of ['Why are refunds off by a cent?', 'Fixed the refund rounding', 'Make refunds exact', 'No more items to load']) {
      expect(text).toContain(words);
    }
    expect(text.indexOf('Why are refunds')).toBeLessThan(text.indexOf('Fixed the refund rounding'));
  });

  it('says there is nothing to display, or that more is loading', () => {
    expect(screenText(<Feed {...props} items={[]} />)).toBe('No items to display');
    expect(screenText(<Feed {...props} items={[]} isLoading hasMore />)).toBe('Loading more...');
  });

  it('shows a load error with a Retry button', () => {
    expect(screenText(<Feed {...props} items={[]} hasMore loadError="Failed to load more data" />)).toBe('No items to display Failed to load more data Retry');
  });

  it('keeps the scroll-to-top button hidden until the feed is scrolled', () => {
    expect(renderToStaticMarkup(<ScrollToTop targetRef={{ current: null }} />)).toBe('');
  });
});

describe('session detail page', () => {
  const props = { tabs: <nav>Tabs</nav>, session: ref, isLoading: false, hasMore: false, onLoadMore: none, onDeleted: none, onBack: none };

  it('shows the way back, the title, the session id and its items with category chips', () => {
    const text = screenText(<SessionDetailPage {...props} title="Refund rounding fix" items={[prompt, observation, summary]} />);
    expect(text).toStartWith('Tabs ← Back to sessions Refund rounding fix claude · sess-auth-42');
    expect(text).toContain('Prompt (1) Summary (1) Bugfix (1) 3 of 3');
    expect(text).toContain('Fixed the refund rounding');
  });

  it('shows only the session id when there is no title, and an empty feed when it has no items', () => {
    const text = screenText(<SessionDetailPage {...props} title={null} items={[]} />);
    expect(text).toBe('Tabs ← Back to sessions claude · sess-auth-42 No items to display');
  });

  it('shows a load error under the session', () => {
    const text = screenText(<SessionDetailPage {...props} title={null} items={[]} hasMore loadError="HTTP 500" />);
    expect(text).toContain('HTTP 500 Retry');
  });
});
