import { spawn } from 'child_process';
import { styleText } from 'node:util';
import { authenticatedViewerUrl } from '../../shared/worker-auth.js';
import { getViewerBaseUrl, getWorkerPort } from '../../shared/worker-utils.js';

export function viewerLinks(): { address: string; fullLink: string } {
  const address = getViewerBaseUrl(getWorkerPort());
  return { address, fullLink: authenticatedViewerUrl(address) };
}

function openerFor(platform: NodeJS.Platform, url: string): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  if (platform === 'darwin') return { command: 'open', args: [url] };
  return { command: 'xdg-open', args: [url] };
}

function openInBrowser(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const { command, args } = openerFor(process.platform, url);
    try {
      const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

export async function runViewerCommand(extraArgs: string[] = []): Promise<void> {
  const { address, fullLink } = viewerLinks();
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
