import { spawnSync, type SpawnSyncReturns } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import path from 'path';
import { writeFileAtomic } from '../../shared/atomic-json.js';
import { BUN_NO_AUTO_INSTALL_FLAG } from '../../shared/bun-auto-install.js';

/**
 * Restarting the worker on a machine where systemd cannot do it (no user session, as on many
 * VMs). Only files under the home folder are assumed to survive a rebuilt machine, so the
 * restart command lives there, and two triggers point at it:
 *  - a shell startup block in ~/.profile (and ~/.bashrc when present): lives in the home folder,
 *    but only runs when a login or interactive shell opens;
 *  - a cron @reboot entry: runs at boot, but the crontab lives outside the home folder and is
 *    lost when the machine is rebuilt, and it only helps where a cron service runs.
 */

export const WORKER_STARTER_FILE = 'start-worker.sh';
export const WORKER_START_BLOCK_BEGIN = '# >>> memindex worker start (remove this block to stop it) >>>';
export const WORKER_START_BLOCK_END = '# <<< memindex worker start <<<';
export const WORKER_START_CRON_MARKER = '# memindex-worker-start';

export type WorkerRestartLevel = 'boot' | 'login' | 'none' | 'off' | 'skipped';

export interface WorkerRestartOutcome {
  level: WorkerRestartLevel;
  /** What will start the worker, in words fit for the setup output. */
  summary: string;
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

export function buildWorkerStarterScript(options: {
  runtimePath: string;
  scriptPath: string;
  dataDir: string;
  pathEnv?: string;
}): string {
  return [
    '#!/bin/sh',
    '# Written by MemIndex setup. Starts the worker when it is not running; safe to run at any time.',
    ...(options.pathEnv ? [`PATH=${shellQuote(options.pathEnv)}; export PATH`] : []),
    `MEMINDEX_DATA_DIR=${shellQuote(options.dataDir)}; export MEMINDEX_DATA_DIR`,
    // Same optional secrets file the systemd unit reads.
    'set -a',
    '[ -f "$HOME/.memindex/worker.env" ] && . "$HOME/.memindex/worker.env"',
    'set +a',
    `exec ${shellQuote(options.runtimePath)} ${BUN_NO_AUTO_INSTALL_FLAG} ${shellQuote(options.scriptPath)} start >/dev/null 2>&1`,
    '',
  ].join('\n');
}

export function buildShellStartBlock(starterPath: string): string {
  return [
    WORKER_START_BLOCK_BEGIN,
    `[ -f ${shellQuote(starterPath)} ] && ( /bin/sh ${shellQuote(starterPath)} & ) >/dev/null 2>&1`,
    WORKER_START_BLOCK_END,
    '',
  ].join('\n');
}

/** Replaces the block in `text` when there is one, else appends it. */
export function withShellStartBlock(text: string, block: string): string {
  const begin = text.indexOf(WORKER_START_BLOCK_BEGIN);
  const endMarker = text.indexOf(WORKER_START_BLOCK_END, begin);
  if (begin !== -1 && endMarker !== -1) {
    const after = text.indexOf('\n', endMarker);
    return text.slice(0, begin) + block + (after === -1 ? '' : text.slice(after + 1));
  }
  const separator = text === '' || text.endsWith('\n') ? '' : '\n';
  return text + separator + block;
}

export type RunCrontab = (args: string[], input?: string) => Pick<SpawnSyncReturns<string>, 'status' | 'error' | 'stdout' | 'stderr'>;

const defaultRunCrontab: RunCrontab = (args, input) =>
  spawnSync('crontab', args, { encoding: 'utf-8', input, timeout: 10_000, stdio: ['pipe', 'pipe', 'pipe'] });

/** Adds (or refreshes) the @reboot line. Returns why it could not, or null when it did. */
export function installRebootCron(starterPath: string, run: RunCrontab = defaultRunCrontab): string | null {
  const listed = run(['-l']);
  if (listed.error) return `crontab is not available (${listed.error.message})`;
  const stderr = String(listed.stderr ?? '');
  // "no crontab for <user>" exits non-zero and means an empty table.
  if (listed.status !== 0 && !/no crontab/i.test(stderr)) {
    return `crontab could not be read (${stderr.trim() || `exit code ${listed.status}`})`;
  }
  const kept = listed.status === 0
    ? String(listed.stdout ?? '').split('\n').filter((line) => line.trim() !== '' && !line.includes(WORKER_START_CRON_MARKER))
    : [];
  // A % in a crontab command line means a newline.
  const entry = `@reboot /bin/sh ${shellQuote(starterPath).replace(/%/g, '\\%')} ${WORKER_START_CRON_MARKER}`;
  const written = run(['-'], [...kept, entry, ''].join('\n'));
  if (written.error || written.status !== 0) {
    return `crontab could not be written (${written.error?.message || String(written.stderr ?? '').trim() || `exit code ${written.status}`})`;
  }
  return null;
}

export interface WorkerAutorestartOptions {
  env?: NodeJS.ProcessEnv;
  runtimePath: string;
  scriptPath: string;
  dataDir: string;
  runCrontab?: RunCrontab;
}

/** Sets up the fallback and says plainly what, if anything, will start the worker. */
export function installWorkerAutorestart(options: WorkerAutorestartOptions): WorkerRestartOutcome {
  const env = options.env ?? process.env;
  const home = env.HOME?.trim() || homedir();
  const starterPath = path.join(options.dataDir, WORKER_STARTER_FILE);
  try {
    writeFileAtomic(starterPath, buildWorkerStarterScript({
      runtimePath: options.runtimePath,
      scriptPath: options.scriptPath,
      dataDir: options.dataDir,
      pathEnv: env.PATH?.trim() || undefined,
    }), { mode: 0o755 });
  } catch (error) {
    return {
      level: 'none',
      summary: `Could not write the worker start script ${starterPath} (${error instanceof Error ? error.message : String(error)}).`,
    };
  }

  const block = buildShellStartBlock(starterPath);
  const profileFiles = [path.join(home, '.profile'), path.join(home, '.bashrc')].filter(
    (file, index) => index === 0 || existsSync(file),
  );
  const profiled: string[] = [];
  for (const file of profileFiles) {
    try {
      const current = existsSync(file) ? readFileSync(file, 'utf-8') : '';
      writeFileAtomic(file, withShellStartBlock(current, block));
      profiled.push(file);
    } catch {
      // Reported through the level below when no file took the block.
    }
  }

  const cronProblem = installRebootCron(starterPath, options.runCrontab);

  if (cronProblem === null) {
    return {
      level: 'boot',
      summary: `A cron @reboot entry starts the worker at boot, if a cron service runs on this machine (setup cannot check that). `
        + `Crontabs live outside your home folder, so a rebuilt machine loses the entry`
        + (profiled.length ? `; ${profiled.join(' and ')} also start it when a shell opens, and they are kept.` : '.'),
    };
  }
  if (profiled.length) {
    return {
      level: 'login',
      summary: `Nothing starts the worker at boot here (${cronProblem}). It starts only when a login or interactive shell opens `
        + `(block in ${profiled.join(' and ')}); a program that runs commands without a login shell will not trigger it. `
        + `To start it yourself, or from your agent's own scheduler every few minutes: /bin/sh ${starterPath}. It does nothing when the worker is already running.`,
    };
  }
  return {
    level: 'none',
    summary: `Nothing on this machine can restart the worker: no systemd user session, ${cronProblem}, and no shell startup file could be written. `
      + `After a restart of the machine, start it yourself, or from your agent's own scheduler every few minutes if it has one: /bin/sh ${starterPath}. It does nothing when the worker is already running.`,
  };
}
