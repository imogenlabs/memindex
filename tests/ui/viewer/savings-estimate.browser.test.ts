import { expect, it } from 'bun:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from '../../helpers/esbuild-build';
import { removeTree } from '../../../src/shared/safe-remove.js';
import { buildSavingsReport } from '../../../src/services/savings/SavingsReport.js';

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium')
  ?? (existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null);
if (process.env.CI && !chrome) throw new Error('CI requires Chrome for savings wording tests');

(chrome ? it : it.skip)('labels viewer totals and both tables as estimates and explains the assumption', async () => {
  const report = buildSavingsReport([{
    id: 1, memory_session_id: 'memory', project: 'shop', type: 'discovery',
    title: 'Retry finding', subtitle: null, narrative: 'Use a backoff.', facts: '[]', concepts: '[]',
    files_read: '[]', files_modified: '[]', discovery_tokens: 10_000,
    observed_model: 'claude-sonnet-4-5', created_at: '2026-11-03T12:00:00Z',
    created_at_epoch: Date.UTC(2026, 10, 3, 12),
  }], 30);
  const bundle = await build({ write: false, bundle: true, platform: 'browser', format: 'iife',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: resolve(import.meta.dir, '../../..'), loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { SavingsPage } from './src/ui/viewer/components/SavingsPage';
      createRoot(document.getElementById('root')).render(<SavingsPage header={<h1>Savings</h1>} project="shop" />);
      (async () => {
        try {
          const deadline = Date.now() + 10000;
          while (!document.querySelector('.savings-total')) {
            if (Date.now() > deadline) throw Error('Savings report did not load');
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          await fetch('/result', { method: 'POST', body: JSON.stringify({
            label: document.querySelector('.savings-total-label').textContent,
            dollars: document.querySelector('.savings-total-dollars').textContent,
            headings: [...document.querySelectorAll('th')].map(node => node.textContent),
            explanation: document.querySelector('.savings-explanation').textContent,
          }) });
        } catch (error) { await fetch('/result', { method: 'POST', body: JSON.stringify({ failure: String(error) }) }); }
      })();
    ` } });
  let receive!: (value: any) => void;
  const result = new Promise<any>(resolve => { receive = resolve; });
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/') return new Response('<div id="root"></div><script src="/fixture.js"></script>', { headers: { 'Content-Type': 'text/html' } });
    if (url.pathname === '/fixture.js') return new Response(bundle.outputFiles[0].text, { headers: { 'Content-Type': 'application/javascript' } });
    if (url.pathname === '/api/savings') {
      expect(url.searchParams.get('project')).toBe('shop');
      expect(url.searchParams.get('days')).toBe('30');
      return Response.json(report);
    }
    if (url.pathname === '/result') { receive(await request.json()); return new Response('received'); }
    return new Response('Not found', { status: 404 });
  } });
  const profile = mkdtempSync(join(tmpdir(), 'memindex-savings-browser-'));
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    child = Bun.spawn([chrome!, '--headless', '--use-mock-keychain', '--no-sandbox', '--disable-gpu', '--disable-background-networking',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--no-first-run',
      `--user-data-dir=${profile}`, server.url.href], { stdout: 'ignore', stderr: 'ignore' });
    const value = await Promise.race([result, new Promise(resolve => { timeout = setTimeout(() => resolve({ failure: 'Browser timed out' }), 20000); })]);
    expect(value.failure).toBeUndefined();
    expect(value.label).toBe('estimated tokens saved in shop');
    expect(value.dollars).toContain('estimate');
    expect(value.headings).toEqual(['Project', 'Tokens saved (estimate)', 'Dollars saved (estimate)',
      'Day', 'Tokens saved (estimate)', 'Dollars saved (estimate)']);
    expect(value.explanation).toContain('Estimated savings assume that reading each note replaces repeating the work recorded for it.');
    expect(value.explanation).toContain('Reuse and avoided work are not measured');
    expect(value.explanation).toContain('capture, summarizing, retrieval, and injected context');
    expect(value.explanation).not.toContain('what you saved');
  } finally {
    clearTimeout(timeout);
    if (child) { child.kill(); await child.exited; }
    server.stop(true);
    removeTree(profile, tmpdir());
  }
}, 30000);
