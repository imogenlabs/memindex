import { afterEach, describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App } from '../../../src/ui/viewer/App.js';
import { ErrorBoundary } from '../../../src/ui/viewer/components/ErrorBoundary.js';
import { LogsDrawer } from '../../../src/ui/viewer/components/LogsModal.js';
import { useSessionCatalog, SESSION_CATALOG_PAGE_SIZE } from '../../../src/ui/viewer/hooks/useSessionCatalog.js';
import { useSSE } from '../../../src/ui/viewer/hooks/useSSE.js';
import { installViewerGlobals, screenText } from '../../helpers/viewer-render.js';

const WELCOME_DISMISSED = { 'memindex-welcome-dismissed-v3': 'true' };
const originalFetch = globalThis.fetch;
let restoreGlobals: (() => void) | null = null;
afterEach(() => {
  restoreGlobals?.();
  restoreGlobals = null;
  globalThis.fetch = originalFetch;
});

describe('the viewer app on first paint', () => {
  it('opens on the timeline with the header, both tabs and an empty feed', () => {
    restoreGlobals = installViewerGlobals({ storage: WELCOME_DISMISSED });
    const html = renderToStaticMarkup(<App />);
    expect(screenText(<App />)).toBe('MemIndex . Feed disconnected · Cloud freshness unknown All Projects Timeline Sessions Savings Loading more...');
    expect(html).toContain('aria-pressed="true">Timeline');
    expect(html).toContain('title="Toggle Console"');
  });

  it('greets a first-time visitor with the welcome card', () => {
    restoreGlobals = installViewerGlobals();
    const text = screenText(<App />);
    expect(text).toStartWith('MemIndex . Feed disconnected · Cloud freshness unknown All Projects Timeline Sessions Savings Loading more...');
    expect(text).toContain('Welcome to MemIndex Persistent memory for your coding agents.');
    expect(text).toContain('Ask your agent or run /mem-search to find past work.');
    expect(text).not.toContain('Ask Claude');
    expect(text).toContain('How it works · memindex.ai');
  });

  it('opens the session list at #/sessions', () => {
    restoreGlobals = installViewerGlobals({ hash: '#/sessions', storage: WELCOME_DISMISSED });
    const html = renderToStaticMarkup(<App />);
    expect(screenText(<App />)).toBe('MemIndex . Feed disconnected · Cloud freshness unknown All Projects Timeline Sessions Savings No sessions to display');
    expect(html).toContain('aria-pressed="true">Sessions');
  });

  it('opens one session at #/sessions/<platform>/<id>', () => {
    restoreGlobals = installViewerGlobals({ hash: '#/sessions/codex/sess%2F7', storage: WELCOME_DISMISSED });
    expect(screenText(<App />)).toBe('MemIndex . Feed disconnected · Cloud freshness unknown All Projects Timeline Sessions Savings ← Back to sessions codex · sess/7 Loading more...');
  });
});

describe('live stream and session catalog before they answer', () => {
  it('starts with no live items, no projects and nothing processing', () => {
    let live: ReturnType<typeof useSSE> | undefined;
    function Probe() {
      live = useSSE({ onItemDeleted() {}, onSessionDeleted() {}, onLiveItem() {} });
      return <p>{live.projects.length} projects, {live.observations.length + live.summaries.length + live.prompts.length} items, queue {live.queueDepth}</p>;
    }
    expect(screenText(<Probe />)).toBe('0 projects, 0 items, queue 0');
    expect(live!.isProcessing).toBe(false);
  });

  it('asks for the first page of a project\'s sessions, and reports a failed load', async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (url: string) => {
      requested.push(url);
      return new Response('unavailable', { status: 503 });
    }) as typeof fetch;
    let catalog: ReturnType<typeof useSessionCatalog> | undefined;
    function Probe() {
      catalog = useSessionCatalog();
      return <p>{catalog.isLoading ? 'loading' : `${catalog.sessions.length} sessions`}</p>;
    }
    expect(screenText(<Probe />)).toBe('0 sessions');
    await catalog!.refresh('billing-api');
    expect(requested).toEqual([`/api/sessions?offset=0&limit=${SESSION_CATALOG_PAGE_SIZE}&project=billing-api`]);
  });
});

describe('error boundary', () => {
  it('shows its children while nothing has gone wrong', () => {
    expect(screenText(<ErrorBoundary><p>Feed is fine</p></ErrorBoundary>)).toBe('Feed is fine');
  });

  it('replaces the page with a readable message and the error details when a child throws', () => {
    const boundary = new ErrorBoundary({ children: <p>Feed is fine</p> });
    boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError(new Error('feed exploded')) };
    const text = screenText(boundary.render() as React.ReactElement);
    expect(text).toBe('Something went wrong The application encountered an error. Please refresh the page to try again. Error details Error: feed exploded');
  });
});

describe('logs drawer', () => {
  it('renders nothing while closed', () => {
    expect(renderToStaticMarkup(<LogsDrawer isOpen={false} onClose={() => {}} />)).toBe('');
  });

  it('shows the console controls, every level and component filter, and an empty log when opened', () => {
    const html = renderToStaticMarkup(<LogsDrawer isOpen onClose={() => {}} />);
    const text = screenText(<LogsDrawer isOpen onClose={() => {}} />);
    expect(text).toStartWith('Console Auto-refresh');
    for (const label of ['🔗 Alignment', 'Debug', 'Info', 'Warn', 'Error', 'Hook', 'Worker', 'SDK', 'Parser', 'DB', 'System', 'HTTP', 'Session', 'Chroma', 'Other']) {
      expect(text).toContain(label);
    }
    expect(text).toEndWith('No logs available');
    for (const title of ['Refresh logs', 'Scroll to bottom', 'Clear logs', 'Close console']) expect(html).toContain(`title="${title}"`);
  });
});

describe('page entry point', () => {
  it('refuses to start without the root element the page template provides', async () => {
    const scope = globalThis as Record<string, unknown>;
    const previous = Object.getOwnPropertyDescriptor(scope, 'document');
    Object.defineProperty(scope, 'document', { configurable: true, writable: true, value: { getElementById: () => null } });
    try {
      await expect(import('../../../src/ui/viewer/index.js')).rejects.toThrow('Root element not found');
    } finally {
      if (previous) Object.defineProperty(scope, 'document', previous);
      else delete scope.document;
    }
  });

  it('loads the shared types module, which holds no runtime code', async () => {
    expect(Object.keys(await import('../../../src/ui/viewer/types.js'))).toEqual([]);
  });
});
