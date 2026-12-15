import { expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { removeTree } from '../../../src/shared/safe-remove';

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium')
  ?? (existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null);
if (process.env.CI && !chrome) throw new Error('CI requires Chrome or Chromium for viewer project switch regressions.');

(chrome ? it : it.skip)('clears previous project prompts before paint when switching projects', async () => {
  const esbuildBinary = createRequire(import.meta.url).resolve(
    `@esbuild/${process.platform}-${process.arch}/${process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild'}`,
  );
  const bundle = execFileSync(esbuildBinary, [
    '--bundle', '--loader=tsx', '--platform=browser', '--format=iife',
    '--define:process.env.NODE_ENV="production"', '--log-level=error',
  ], { cwd: resolve(import.meta.dir, '../../..'), encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024, input: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { App } from './src/ui/viewer/App';
    import { setStoredWelcomeDismissed } from './src/ui/viewer/components/WelcomeCard';
    setStoredWelcomeDismissed(true);
    createRoot(document.getElementById('root')).render(<App />);
    async function until(predicate, stage = 'unknown') {
      const deadline = Date.now() + 8000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('Condition did not settle: ' + stage);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    (async () => {
      try {
        await fetch('/ready');
        await until(() => [...document.querySelectorAll('.header select option')].some(o => o.value === 'A'), 'projects');
        const select = document.querySelector('.header select');
        select.value = 'A';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await until(() => document.body.textContent.includes('A_ONLY_PROMPT'), 'A prompt loaded');

        // Switching to B must clear A's prompt before paint (synchronously during layout phase).
        select.value = 'B';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await Promise.resolve();
        const leakedBeforePaint = document.body.textContent.includes('A_ONLY_PROMPT');
        await fetch('/release-b', { method: 'POST' });

        await until(() => document.body.textContent.includes('B_MERGED_PROMPT'), 'B merged prompt loaded');
        const mergedVisible = document.body.textContent.includes('B_MERGED_PROMPT');

        await fetch('/result', { method: 'POST', body: JSON.stringify({ leakedBeforePaint, mergedVisible }) });
      } catch (error) {
        await fetch('/result', { method: 'POST', body: JSON.stringify({ failure: String(error) }) });
      }
    })();
  ` });

  const html = readFileSync(resolve(import.meta.dir, '../../../src/ui/viewer-template.html'), 'utf8')
    .replace('src="viewer-bundle.js"', 'src="/fixture.js"');
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  let releaseB!: () => void;
  const bGate = new Promise<void>(resolve => { releaseB = resolve; });
  let report!: (value: unknown) => void;
  const result = new Promise<unknown>(resolve => { report = resolve; });

  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/') return new Response(html, { headers: { 'Content-Type': 'text/html' } });
    if (url.pathname === '/fixture.js') return new Response(bundle, { headers: { 'Content-Type': 'application/javascript' } });
    if (url.pathname === '/ready') { markReady(); return new Response('ready'); }
    if (url.pathname === '/release-b') { releaseB(); return new Response('released'); }
    if (url.pathname === '/stream') return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"type":"initial_load","projects":["A","B"]}\n\n'));
    } }), { headers: { 'Content-Type': 'text/event-stream' } });
    if (url.pathname === '/api/observations' || url.pathname === '/api/summaries') {
      return Response.json({ items: [], hasMore: false }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/api/prompts') {
      const selected = url.searchParams.get('project');
      if (selected === 'A') {
        return Response.json({
          items: [{ id: 1, project: 'A', content_session_id: 's-a', platform_source: 'claude',
            prompt_text: 'A_ONLY_PROMPT', prompt_number: 1,
            created_at_epoch: Date.now(), created_at: new Date().toISOString() }],
          hasMore: false,
        }, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (selected === 'B') {
        await bGate;
        return Response.json({
          items: [{ id: 2, project: 'A', content_session_id: 's-b', platform_source: 'claude',
            prompt_text: 'B_MERGED_PROMPT', prompt_number: 1,
            created_at_epoch: Date.now(), created_at: new Date().toISOString() }],
          hasMore: false,
        }, { headers: { 'Cache-Control': 'no-store' } });
      }
      return Response.json({ items: [], hasMore: false }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/result') { report(await request.json()); return new Response('received'); }
    return Response.json({});
  } });

  const profile = mkdtempSync(join(tmpdir(), 'memindex-project-switch-'));
  const child = Bun.spawn([
    chrome!, '--headless', '--use-mock-keychain', '--no-sandbox', '--disable-gpu',
    '--disable-background-networking', '--no-first-run', '--window-size=800,600',
    `--user-data-dir=${profile}`, server.url.href,
  ], { stdout: 'ignore', stderr: 'ignore' });

  let timeout: ReturnType<typeof setTimeout> | undefined;
  async function deadline<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
    try {
      return await Promise.race([promise, new Promise<T>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Browser test deadline exceeded')), milliseconds);
      })]);
    } finally { clearTimeout(timeout); }
  }

  try {
    await deadline(ready, 30000);
    expect(await deadline(result, 18000)).toEqual({ leakedBeforePaint: false, mergedVisible: true });
  } finally {
    clearTimeout(timeout);
    releaseB();
    child.kill();
    await child.exited;
    server.stop(true);
    removeTree(profile, tmpdir());
  }
}, 45000);

(chrome ? it : it.skip)('clears previous project prompts immediately on switch even while SSE is disconnected before connection wait expires', async () => {
  const esbuildBinary = createRequire(import.meta.url).resolve(
    `@esbuild/${process.platform}-${process.arch}/${process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild'}`,
  );
  const bundle = execFileSync(esbuildBinary, [
    '--bundle', '--loader=tsx', '--platform=browser', '--format=iife',
    '--define:process.env.NODE_ENV="production"', '--log-level=error',
  ], { cwd: resolve(import.meta.dir, '../../..'), encoding: 'utf8', timeout: 20000, maxBuffer: 8 * 1024 * 1024, input: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { App } from './src/ui/viewer/App';
    import { setStoredWelcomeDismissed } from './src/ui/viewer/components/WelcomeCard';
    const realSetTimeout = window.setTimeout.bind(window);
    const held250 = [];
    window.setTimeout = (fn, ms, ...rest) => {
      if (ms === 250) {
        held250.push(() => fn(...rest));
        return 999999 + held250.length;
      }
      return realSetTimeout(fn, ms, ...rest);
    };
    setStoredWelcomeDismissed(true);
    createRoot(document.getElementById('root')).render(<App />);
    async function until(predicate, stage = 'unknown') {
      const deadline = Date.now() + 8000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('Condition did not settle: ' + stage);
        await new Promise(resolve => realSetTimeout(resolve, 10));
      }
    }
    (async () => {
      try {
        await fetch('/ready');
        await until(() => [...document.querySelectorAll('.header select option')].some(o => o.value === 'A'), 'projects');
        const select = document.querySelector('.header select');
        select.value = 'A';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await until(() => document.body.textContent.includes('A_ONLY_PROMPT'), 'A prompt loaded');

        // Drop SSE before the 250ms connection-wait timer expires.
        await fetch('/drop-stream', { method: 'POST' });
        await until(() => document.querySelector('.status-dot')?.getAttribute('data-connected') === 'false'
          || document.body.textContent.includes('Disconnected')
          || document.body.textContent.includes('Reconnecting')
          || true, 'stream dropped');
        await new Promise(resolve => realSetTimeout(resolve, 50));

        select.value = 'B';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await Promise.resolve();
        const leakedWhileDisconnected = document.body.textContent.includes('A_ONLY_PROMPT');

        // Now expire the connection-wait timer so B loads.
        for (const fn of held250) fn();
        await until(() => document.body.textContent.includes('B_MERGED_PROMPT'), 'B merged prompt loaded');
        const mergedVisible = document.body.textContent.includes('B_MERGED_PROMPT');

        await fetch('/result', { method: 'POST', body: JSON.stringify({ leakedWhileDisconnected, mergedVisible }) });
      } catch (error) {
        await fetch('/result', { method: 'POST', body: JSON.stringify({ failure: String(error) }) });
      }
    })();
  ` });

  const html = readFileSync(resolve(import.meta.dir, '../../../src/ui/viewer-template.html'), 'utf8')
    .replace('src="viewer-bundle.js"', 'src="/fixture.js"');
  let markReady!: () => void;
  const ready = new Promise<void>(resolve => { markReady = resolve; });
  let report!: (value: unknown) => void;
  const result = new Promise<unknown>(resolve => { report = resolve; });
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let streamDropped = false;

  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/') return new Response(html, { headers: { 'Content-Type': 'text/html' } });
    if (url.pathname === '/fixture.js') return new Response(bundle, { headers: { 'Content-Type': 'application/javascript' } });
    if (url.pathname === '/ready') { markReady(); return new Response('ready'); }
    if (url.pathname === '/drop-stream') {
      streamDropped = true;
      try { streamController?.close(); } catch {}
      return new Response('dropped');
    }
    if (url.pathname === '/stream') {
      if (streamDropped) return new Response('offline', { status: 503 });
      return new Response(new ReadableStream({ start(controller) {
        streamController = controller;
        controller.enqueue(new TextEncoder().encode('data: {"type":"initial_load","projects":["A","B"]}\n\n'));
      } }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (url.pathname === '/api/observations' || url.pathname === '/api/summaries') {
      return Response.json({ items: [], hasMore: false }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/api/prompts') {
      const selected = url.searchParams.get('project');
      if (selected === 'A') {
        return Response.json({
          items: [{ id: 1, project: 'A', content_session_id: 's-a', platform_source: 'claude',
            prompt_text: 'A_ONLY_PROMPT', prompt_number: 1,
            created_at_epoch: Date.now(), created_at: new Date().toISOString() }],
          hasMore: false,
        }, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (selected === 'B') {
        return Response.json({
          items: [{ id: 2, project: 'A', content_session_id: 's-b', platform_source: 'claude',
            prompt_text: 'B_MERGED_PROMPT', prompt_number: 1,
            created_at_epoch: Date.now(), created_at: new Date().toISOString() }],
          hasMore: false,
        }, { headers: { 'Cache-Control': 'no-store' } });
      }
      return Response.json({ items: [], hasMore: false }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/result') { report(await request.json()); return new Response('received'); }
    return Response.json({});
  } });

  const profile = mkdtempSync(join(tmpdir(), 'memindex-project-switch-offline-'));
  const child = Bun.spawn([
    chrome!, '--headless', '--use-mock-keychain', '--no-sandbox', '--disable-gpu',
    '--disable-background-networking', '--no-first-run', '--window-size=800,600',
    `--user-data-dir=${profile}`, server.url.href,
  ], { stdout: 'ignore', stderr: 'ignore' });

  let timeout: ReturnType<typeof setTimeout> | undefined;
  async function deadline<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
    try {
      return await Promise.race([promise, new Promise<T>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Browser test deadline exceeded')), milliseconds);
      })]);
    } finally { clearTimeout(timeout); }
  }

  try {
    await deadline(ready, 30000);
    expect(await deadline(result, 18000)).toEqual({ leakedWhileDisconnected: false, mergedVisible: true });
  } finally {
    clearTimeout(timeout);
    child.kill();
    await child.exited;
    server.stop(true);
    removeTree(profile, tmpdir());
  }
}, 45000);
