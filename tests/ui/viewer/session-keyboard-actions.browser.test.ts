import { expect, it } from 'bun:test';
import { build } from '../../helpers/esbuild-build';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const chrome = Bun.which('google-chrome') ?? Bun.which('chromium')
  ?? (existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null);

for (const key of ['Enter', 'Space'] as const) {
  (chrome ? it : it.skip)(`activates session buttons with native ${key} without opening the card`, async () => {
    const session = { content_session_id: 'owned-session', platform_source: 'claude',
      project: 'owned-project', custom_title: null, item_count: 1, started_at_epoch: Date.now() };
    const bundle = await build({
      write: false, bundle: true, platform: 'browser', format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
      stdin: { resolveDir: resolve(import.meta.dir, '../../..'), loader: 'tsx', contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { SessionCard } from './src/ui/viewer/components/SessionCard';
        window.opens = 0; window.deletes = 0; window.confirm = () => true;
        createRoot(document.getElementById('root')).render(<><button id="outside">Outside</button><SessionCard session={${JSON.stringify(session)}}
          onOpen={() => window.opens++} onDelete={async () => { window.deletes++; }} /></>);
      ` },
    });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
      return new URL(request.url).pathname === '/fixture.js'
        ? new Response(bundle.outputFiles[0].text, { headers: { 'Content-Type': 'application/javascript' } })
        : new Response('<div id="root"></div><script src="/fixture.js"></script>', { headers: { 'Content-Type': 'text/html' } });
    } });
    const profile = mkdtempSync(join(tmpdir(), 'memindex-session-keyboard-'));
    const child = Bun.spawn([chrome!, '--headless', '--use-mock-keychain', '--no-sandbox', '--disable-gpu',
      '--disable-background-networking', '--no-first-run', '--remote-debugging-port=0',
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
      `--user-data-dir=${profile}`, server.url.href], { stdout: 'ignore', stderr: 'ignore' });
    let socket: WebSocket | undefined;
    try {
      const startupDeadline = Date.now() + 10000;
      const portFile = join(profile, 'DevToolsActivePort');
      let port = '';
      while (!/^\d+$/.test(port)) {
        if (Date.now() > startupDeadline) throw new Error('Owned browser did not start');
        if (existsSync(portFile)) port = readFileSync(portFile, 'utf8').split('\n')[0];
        if (!/^\d+$/.test(port)) await Bun.sleep(10);
      }
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const target = targets.find((entry: any) => entry.type === 'page' && entry.url === server.url.href);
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
      const settle = () => evaluate('new Promise(async resolve => { for(let i=0;i<4;i++) await new Promise(r => setTimeout(r, 16)); resolve(true); })');
      const press = async (value: 'Enter' | 'Space' | 'Escape') => {
        const code = value === 'Enter' ? 13 : value === 'Space' ? 32 : 27;
        const event = { key: value === 'Space' ? ' ' : value, code: value,
          windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
        const text = value === 'Enter' ? '\r' : value === 'Space' ? ' ' : undefined;
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, text, unmodifiedText: text });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
        await settle();
      };
      const click = async (selector: string) => {
        const { x, y } = await evaluate(`(() => {
          const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
        await settle();
      };
      await send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await send('Page.bringToFront');
      const renderDeadline = Date.now() + 10000;
      while (!await evaluate('!!document.querySelector(".session-card")')) {
        if (Date.now() > renderDeadline) throw new Error('Session card did not render');
        await Bun.sleep(10);
      }
      const triggerIcon = '.session-card-menu-trigger circle:first-child';
      const hasMenu = () => evaluate('!!document.querySelector(".session-card-menu")');
      await click(triggerIcon);
      const clickedOpen = await hasMenu();
      await click(triggerIcon);
      const clickedClosed = !await hasMenu();
      // Put both the baseline and the fixed UI in the same state before testing outside dismissal.
      if (clickedClosed) await click(triggerIcon);
      await click('#outside');
      const outsideClosed = !await hasMenu();
      const outsideFocused = await evaluate('document.activeElement.id === "outside"');

      await evaluate('document.querySelector(".session-card").focus()'); await press(key);
      const ownCardOpens = await evaluate('window.opens');
      await evaluate('window.opens=0;document.querySelector(".session-card-menu-trigger").focus()');
      await press(key);
      const buttonOpens = await evaluate('window.opens');
      const menuOpened = await evaluate('!!document.querySelector(".session-card-menu")');
      if (!menuOpened) { await evaluate('document.querySelector(".session-card-menu-trigger").click()'); await settle(); }
      await evaluate('document.querySelector(".session-card-menu-item").focus()');
      await press('Escape');
      const escaped = await evaluate('!document.querySelector(".session-card-menu")');
      const restoredFocus = await evaluate('document.activeElement === document.querySelector(".session-card-menu-trigger")');
      await evaluate('document.querySelector(".session-card-menu-trigger").click()'); await settle();
      await evaluate('window.opens=0;document.querySelector(".session-card-menu-item--danger").focus()');
      await press(key);
      const deleteOpens = await evaluate('window.opens');
      const deletes = await evaluate('window.deletes');
      expect({ clickedOpen, clickedClosed, outsideClosed, outsideFocused, restoredFocus, ownCardOpens, buttonOpens, menuOpened, deleteOpens, deletes, escaped }).toEqual({
        clickedOpen: true, clickedClosed: true, outsideClosed: true, outsideFocused: true, restoredFocus: true,
        ownCardOpens: 1, buttonOpens: 0, menuOpened: true, deleteOpens: 0, deletes: 1, escaped: true,
      });
    } finally {
      socket?.close(); child.kill(); await child.exited; server.stop(true);
      rmSync(profile, { recursive: true, force: true });
    }
  }, 30000);
}
