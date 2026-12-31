import { styleText } from 'node:util';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { updateSettingsDocument } from '../../shared/settings-document.js';
import { readFlatSettings } from '../utils/settings.js';
import { buildWorkerUrl } from '../../shared/worker-utils.js';
import { verifiedWorkerAuth, WorkerIdentityError } from '../../shared/worker-auth.js';

const DEFAULT_HUB_URL = 'https://memindex.ai';
const SYNC_KEYS = [
  'MEMINDEX_CLOUD_SYNC_TOKEN',
  'MEMINDEX_CLOUD_SYNC_USER_ID',
  'MEMINDEX_CLOUD_SYNC_HUB_URL',
] as const;

export type ConnectResult =
  | { ok: true; userId: string; hubUrl: string }
  | { ok: false; message: string };

function readOption(args: string[], name: string): string | undefined {
  const inline = args.find(arg => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1).trim() || undefined;
  const at = args.indexOf(name);
  const next = at === -1 ? undefined : args[at + 1];
  return next && !next.startsWith('--') ? next.trim() : undefined;
}

function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export async function connectSync(options: {
  key: string;
  serverUrl: string;
  settingsPath?: string;
  fetchImpl?: typeof fetch;
}): Promise<ConnectResult> {
  const hubUrl = trimUrl(options.serverUrl);
  const fetchImpl = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchImpl(`${hubUrl}/v1/account/sync`, {
      headers: { Authorization: `Bearer ${options.key}` },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not reach ${hubUrl}: ${reason}` };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      message: 'That key cannot sync. Sync needs the account key you made in your account at memindex.ai/v1/account, not a read-only or single-project key, and the account must still be active.',
    };
  }
  if (!response.ok) {
    return { ok: false, message: `${hubUrl} answered HTTP ${response.status}. Try again in a minute.` };
  }

  let userId: unknown;
  try {
    userId = ((await response.json()) as { userId?: unknown }).userId;
  } catch {
    userId = undefined;
  }
  if (typeof userId !== 'string' || !userId) {
    return { ok: false, message: `${hubUrl} did not say whose key this is, so sync was left off.` };
  }

  const written = updateSettingsDocument(options.settingsPath ?? USER_SETTINGS_PATH, {
    MEMINDEX_CLOUD_SYNC_TOKEN: options.key,
    MEMINDEX_CLOUD_SYNC_USER_ID: userId,
    MEMINDEX_CLOUD_SYNC_HUB_URL: hubUrl,
  }, {}, undefined, { quarantineCorrupt: false });
  if (written.status === 'refused') {
    const reason = written.error instanceof Error ? written.error.message : String(written.error);
    return { ok: false, message: `Could not save the sync settings: ${reason}` };
  }
  return { ok: true, userId, hubUrl };
}

export function disconnectSync(settingsPath: string = USER_SETTINGS_PATH): { ok: boolean; message?: string } {
  const blanked = Object.fromEntries(SYNC_KEYS.map(key => [key, '']));
  const written = updateSettingsDocument(settingsPath, blanked, {}, undefined, { quarantineCorrupt: false });
  if (written.status === 'refused') {
    return { ok: false, message: written.error instanceof Error ? written.error.message : String(written.error) };
  }
  return { ok: true };
}

export function describeStatus(status: Record<string, any>): string[] {
  if (!status.configured) {
    return ['Sync is off on this machine. Turn it on with: npx memindex sync connect'];
  }
  const pending = status.pending ?? {};
  const waiting = Object.values(pending).reduce<number>((sum, n) => sum + (typeof n === 'number' ? n : 0), 0);
  const lines = [
    `Sync is on. This machine is ${status.deviceId ?? 'unnamed'}.`,
    status.hub?.reachable ? 'The hub answered just now.' : `The hub did not answer${status.hub?.error ? `: ${status.hub.error}` : '.'}`,
    waiting === 0 ? 'Nothing is waiting to upload.' : `${waiting} item${waiting === 1 ? ' is' : 's are'} waiting to upload.`,
  ];
  if (status.lastError) lines.push(`Last problem: ${status.lastError}`);
  if (status.authError) lines.push('The hub refused this machine\'s key. Run: npx memindex sync connect');
  return lines;
}

async function printStatus(): Promise<number> {
  let response: Response;
  try {
    const url = buildWorkerUrl('/api/sync/status');
    response = await fetch(url, await verifiedWorkerAuth(url, { signal: AbortSignal.timeout(20_000) }));
  } catch (error: unknown) {
    if (error instanceof WorkerIdentityError) {
      console.error(styleText('red', error.message));
      return 1;
    }
    console.error(styleText('red', 'The worker is not running.'));
    console.error(`Start it with: ${styleText('bold', 'npx memindex start')}`);
    return 1;
  }
  if (!response.ok) {
    console.error(styleText('red', `The worker answered HTTP ${response.status}.`));
    return 1;
  }
  for (const line of describeStatus(await response.json() as Record<string, any>)) console.log(line);
  return 0;
}

export async function runSyncCommand(args: string[]): Promise<void> {
  const [subcommand = 'status', ...rest] = args;

  if (subcommand === 'status') {
    // Not process.exit(): on Windows, Node crashes when it is stopped while the
    // request's connection is still closing, and the command reports a failure.
    process.exitCode = await printStatus();
    return;
  }

  if (subcommand === 'disconnect') {
    const result = disconnectSync();
    if (!result.ok) {
      console.error(styleText('red', `Could not turn sync off: ${result.message}`));
      process.exit(1);
    }
    const { runRestartCommand } = await import('./runtime.js');
    console.log('Sync is off. This machine keeps its own copy of your memory.');
    runRestartCommand();
    return;
  }

  if (subcommand === 'connect') {
    const settings = readFlatSettings(USER_SETTINGS_PATH) ?? {};
    const key = readOption(rest, '--key') ?? (typeof settings.MEMINDEX_SERVER_API_KEY === 'string' ? settings.MEMINDEX_SERVER_API_KEY.trim() : '');
    if (!key) {
      console.error(styleText('red', 'No key found.'));
      console.error('Make a key in your account at memindex.ai/v1/account (it is shown once), put it in ~/.memindex/settings.json as MEMINDEX_SERVER_API_KEY and run this again,');
      console.error('or run: npx memindex sync connect --key <your key>');
      process.exit(1);
    }
    const serverUrl = readOption(rest, '--server-url')
      ?? (typeof settings.MEMINDEX_SERVER_URL === 'string' && settings.MEMINDEX_SERVER_URL.trim() ? settings.MEMINDEX_SERVER_URL : DEFAULT_HUB_URL);
    const result = await connectSync({ key, serverUrl });
    if (!result.ok) {
      console.error(styleText('red', result.message));
      process.exit(1);
    }
    console.log(`Sync is on for ${result.hubUrl}. Restarting the worker so it starts syncing.`);
    const { runRestartCommand } = await import('./runtime.js');
    runRestartCommand();
    return;
  }

  console.error(styleText('red', `Unknown sync command: ${subcommand}`));
  console.error('Use: npx memindex sync connect | status | disconnect');
  process.exit(1);
}
