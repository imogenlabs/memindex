import { expect, it } from 'bun:test';
import { build } from 'esbuild';
import express from 'express';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore';
import { DataRoutes } from '../../../src/services/worker/http/routes/DataRoutes';
import { readExportFile } from '../../../src/services/import/export-file';
import { buildOldPluginDatabase, makeTempDir, removeTempDir } from '../../import/fixtures';

// AMEM-70: the viewer's Export button, clicked in a real browser against the
// real GET /api/export route over a fixture database in a temp folder. The
// file the browser saves is read back with the import's own reader.

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium')
  ?? (existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null);

if (process.env.CI && !chrome) {
  throw new Error('CI requires Chrome or Chromium for the viewer Export button test.');
}

async function waitForExportFile(downloads: string, expected: Record<'sessions' | 'prompts' | 'observations' | 'summaries', number>) {
  // Allow busy runners ten seconds, but finish only when all expected rows parse.
  const deadline = Date.now() + 10000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const filename = readdirSync(downloads).find(name => name.endsWith('.memindex.jsonl'));
    if (filename) {
      try {
        const result = readExportFile(join(downloads, filename));
        const counts = Object.fromEntries(Object.entries(result.payload).map(([kind, rows]) => [kind, rows.length]));
        if (Object.entries(expected).every(([kind, count]) => counts[kind] === count)) return { filename, ...result };
        lastError = new Error(`Expected ${JSON.stringify(expected)}, received ${JSON.stringify(counts)}`);
      } catch (error) {
        lastError = error;
      }
    }
    await Bun.sleep(100);
  }
  throw new Error('The browser export file did not contain all expected records within 10 s', { cause: lastError });
}

for (const partial of ['', '{"format":"memindex-export","version":1}\n', '{"format":"memindex-export","version":1}\n{"kind":"summary","row":']) {
  it(`waits for a paused export containing ${partial ? partial.endsWith('\n') ? 'only the header' : 'partial JSON' : 'no bytes'}`, async () => {
    const root = makeTempDir('memindex-export-paused-');
    const file = join(root, 'paused.memindex.jsonl');
    writeFileSync(file, partial);
    let settled = false;
    const pending = waitForExportFile(root, { sessions: 0, prompts: 0, observations: 0, summaries: 1 });
    pending.then(() => { settled = true; }, () => { settled = true; });
    try {
      // Deliberately pause longer than the old 500 ms stability window to reproduce the race.
      await Bun.sleep(750);
      expect(settled).toBe(false);
    } finally {
      writeFileSync(file, '{"format":"memindex-export","version":1}\n{"kind":"summary","row":{}}\n');
      await pending.finally(() => removeTempDir(root));
    }
  });
}

for (const project of ['', 'alpha'] as const) {
  (chrome ? it : it.skip)(`Export downloads ${project ? 'the chosen project' : 'all projects'} and shows the counts`, async () => {
    const bundle = await build({
      write: false, bundle: true, platform: 'browser', format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
      stdin: { resolveDir: resolve(import.meta.dir, '../../..'), loader: 'tsx', contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ExportButton } from './src/ui/viewer/components/ExportButton';
        createRoot(document.getElementById('root')).render(<div className="status"><ExportButton project={${JSON.stringify(project)}} /></div>);
        fetch('/ready');
      ` },
    });
    const styles = readFileSync(resolve(import.meta.dir, '../../../src/ui/viewer-template.html'), 'utf8').match(/<style>([\s\S]*?)<\/style>/)![1];
    const root = makeTempDir('memindex-export-button-');
    const profile = join(root, 'chrome');
    const downloads = join(root, 'downloads');
    mkdirSync(downloads);
    const store = new SessionStore(buildOldPluginDatabase(join(root, 'memindex'), 66));
    let markReady!: () => void;
    const ready = new Promise<void>(resolve => { markReady = resolve; });
    const app = express();
    new DataRoutes(
      {} as never,
      { getSessionStore: () => store, getChromaSync: () => null } as never,
      {} as never, {} as never, {} as never, Date.now(),
    ).setupRoutes(app);
    app.get('/fixture.js', (_request, response) => response.type('application/javascript').send(bundle.outputFiles[0].text));
    app.get('/ready', (_request, response) => { markReady(); response.send('ready'); });
    app.use((_request, response) => response.type('html').send('<style>' + styles + '</style><div id="root"></div><script src="/fixture.js"></script>'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', () => resolve()));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    const child = Bun.spawn([chrome!, '--headless', '--no-sandbox', '--disable-gpu',
      '--disable-background-networking', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, url], { stdout: 'ignore', stderr: 'ignore' });
    let socket: WebSocket | undefined;
    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([ready, new Promise<never>((_, reject) => {
        readyTimer = setTimeout(() => reject(new Error('Owned browser did not become ready')), 30000);
      })]);
      clearTimeout(readyTimer);
      const startupDeadline = Date.now() + 10000;
      const portFile = join(profile, 'DevToolsActivePort');
      let port = '';
      while (!/^\d+$/.test(port)) {
        if (Date.now() > startupDeadline) throw new Error('Owned browser did not start');
        if (existsSync(portFile)) port = readFileSync(portFile, 'utf8').split('\n')[0];
        if (!/^\d+$/.test(port)) await Bun.sleep(10);
      }
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const target = targets.find((entry: any) => entry.type === 'page' && entry.url === url);
      if (!target) throw new Error('Owned browser page was not found');
      socket = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise<void>((resolve, reject) => {
        socket!.addEventListener('open', () => resolve(), { once: true });
        socket!.addEventListener('error', () => reject(new Error('CDP connection failed')), { once: true });
      });
      let id = 0;
      const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
      socket.addEventListener('message', event => {
        const data = JSON.parse(String(event.data));
        const request = pending.get(data.id);
        if (request) {
          pending.delete(data.id);
          if (data.error) request.reject(new Error(data.error.message));
          else request.resolve(data.result);
        }
      });
      const send = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
        const requestId = ++id; pending.set(requestId, { resolve, reject });
        socket!.send(JSON.stringify({ id: requestId, method, params }));
      });
      const evaluate = async (expression: string) => {
        const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
        return result.result.value;
      };
      await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

      const label = await evaluate(`document.querySelector('.export-btn')?.getAttribute('aria-label')`);
      expect(label).toBe(project ? `Export your memory (the ${project} project)` : 'Export your memory (all projects)');
      await evaluate(`document.querySelector('.export-btn').click()`);

      const statusDeadline = Date.now() + 15000;
      let status = '';
      while (!status) {
        if (Date.now() > statusDeadline) throw new Error('No export status appeared: ' + await evaluate('document.body.textContent'));
        status = await evaluate(`document.querySelector('.export-status')?.textContent ?? ''`);
        if (!status) await Bun.sleep(20);
      }
      const expected = project
        ? { sessions: 1, prompts: 1, observations: 1, summaries: 1 }
        : { sessions: 3, prompts: 2, observations: 3, summaries: 1 };
      expect(status).toBe(project
        ? 'Exported 1 session, 1 prompt, 1 observation, 1 summary'
        : 'Exported 3 sessions, 2 prompts, 3 observations, 1 summary');

      // The file the browser saved, read back the way `memindex import` reads it.
      const { filename, payload, exportVersion } = await waitForExportFile(downloads, expected);
      expect(filename).toMatch(project ? /^memindex-export-alpha-/ : /^memindex-export-all-/);
      expect(exportVersion).toBe(1);
      expect({
        sessions: payload.sessions.length,
        prompts: payload.prompts.length,
        observations: payload.observations.length,
        summaries: payload.summaries.length,
      }).toEqual(expected);
    } finally {
      clearTimeout(readyTimer); socket?.close(); child.kill(); await child.exited;
      await new Promise<void>(resolve => server.close(() => resolve()));
      store.close();
      removeTempDir(root);
    }
  }, 80000);
}
