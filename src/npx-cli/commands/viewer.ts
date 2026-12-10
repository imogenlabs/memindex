import { isSafeBrowserUrl } from '../utils/browser-url.js';
import { spawn } from 'child_process';
import { styleText } from 'node:util';
import { authenticatedViewerUrl, verifyWorkerIdentity } from '../../shared/worker-auth.js';
import { buildWorkerUrl, getViewerBaseUrl, getWorkerPort } from '../../shared/worker-utils.js';

export function viewerLinks(): { address: string; fullLink: string } {
  const address = getViewerBaseUrl(getWorkerPort());
  return { address, fullLink: authenticatedViewerUrl(address) };
}

export function openerFor(platform: NodeJS.Platform, url: string): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  if (platform === 'darwin') return { command: 'open', args: [url] };
  return { command: 'xdg-open', args: [url] };
}

const OPENER_WAIT_MS = 1500;

export function openInBrowser(
  url: string,
  waitMs = OPENER_WAIT_MS,
  opener: { command: string; args: string[] } = openerFor(process.platform, url),
): Promise<boolean> {
  if (!isSafeBrowserUrl(url)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const { command, args } = opener;
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
      const timer = setTimeout(() => {
        child.unref();
        resolve(true);
      }, waitMs);
      timer.unref();
      child.once('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    } catch {
      resolve(false);
    }
  });
}

export async function runViewerCommand(extraArgs: string[] = []): Promise<void> {
  const workerVerified = await verifyWorkerIdentity(buildWorkerUrl('')).catch(() => false);
  const viewerAddress = getViewerBaseUrl(getWorkerPort());
  const viewerIsLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(viewerAddress).hostname);
  const verified = workerVerified && (viewerIsLoopback || await verifyWorkerIdentity(viewerAddress).catch(() => false));
  const { address, fullLink } = viewerLinks();
  if (!verified) {
    console.error(styleText('dim', 'The MemIndex worker did not answer as this install, so the link carries no sign-in. Start it with npx memindex start, then run this again.'));
  }
  if (extraArgs.includes('--print')) {
    console.log(fullLink);
    return;
  }
  if (await openInBrowser(fullLink)) {
    console.log(`Opening MemIndex at ${address} in your browser.`);
    return;
  }
  console.log(`Could not open a browser here. Open this link yourself (it carries your sign-in, so keep it private):`);
  console.log(fullLink);
  console.log(styleText('dim', `To print it again: npx memindex viewer --print`));
}
