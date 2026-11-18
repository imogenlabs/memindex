import { execFile, spawn } from 'child_process';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { IS_WINDOWS } from '../utils/paths.js';

const TIMEOUT_MS = 5 * 60 * 1000;
const TERMINATION_GRACE_MS = 1000;

type TerminatePosixGroup = (signal: NodeJS.Signals) => void;
const activePosixGroups = new Set<TerminatePosixGroup>();
const parentSignalHandlers = new Map<NodeJS.Signals, () => void>();
const terminateActivePosixGroups = (signal: NodeJS.Signals) => {
  for (const terminate of [...activePosixGroups]) terminate(signal);
};
const onParentExit = () => terminateActivePosixGroups('SIGKILL');
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  parentSignalHandlers.set(signal, () => {
    terminateActivePosixGroups(signal);
    const ownHandler = parentSignalHandlers.get(signal)!;
    // Prepending lets an existing once-listener retain control too: it has
    // not removed itself yet. Do not replace the installer's own cancellation.
    if (process.listeners(signal).some(listener => listener !== ownHandler)) return;
    onParentExit();
    process.off(signal, ownHandler);
    process.kill(process.pid, signal);
  });
}

function trackPosixGroup(terminate: TerminatePosixGroup): () => void {
  if (activePosixGroups.size === 0) {
    process.on('exit', onParentExit);
    for (const [signal, handler] of parentSignalHandlers) process.prependListener(signal, handler);
  }
  activePosixGroups.add(terminate);
  return () => {
    activePosixGroups.delete(terminate);
    if (activePosixGroups.size === 0) {
      process.off('exit', onParentExit);
      for (const [signal, handler] of parentSignalHandlers) process.off(signal, handler);
    }
  };
}

export interface NpmResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function resolveInstallTimeoutMs(): number {
  const override = process.env.MEMINDEX_INSTALL_TIMEOUT_MS;
  if (override && Number.isFinite(Number(override))) return Number(override);
  return TIMEOUT_MS;
}

export function isEresolve(stderr: string): boolean {
  return /\bERESOLVE\b/.test(stderr) || /code ERESOLVE/.test(stderr);
}

export function extractEresolveBlock(stderr: string): string {
  const start = stderr.search(/While resolving:/);
  if (start === -1) return stderr.trim();
  return stderr.slice(start).trim();
}

export function npmErrorCode(stderr: string): string | null {
  return /npm (?:error|ERR!) code (\w+)/.exec(stderr)?.[1] ?? null;
}

const INHERITED_ALLOW_SCRIPTS_ENV = /^npm_config_allow[-_]scripts$/i;

export function npmChildEnv(parentEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(parentEnv).filter(([name]) => !INHERITED_ALLOW_SCRIPTS_ENV.test(name)),
  );
}

export function runNpmStrict(cwd: string, flags: string[]): Promise<NpmResult> {
  return new Promise((resolve) => {
    const child = spawn('npm', flags, {
      cwd,
      env: npmChildEnv(sanitizeEnv(process.env)),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Own a POSIX process group so a timeout includes npm's children, such
      // as git processes that inherited the captured output pipes.
      ...(IS_WINDOWS ? { shell: process.env.ComSpec ?? 'cmd.exe' } : { detached: true }),
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let spawnError: Error | null = null;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
    const terminatePosixGroup = (signal: NodeJS.Signals) => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch (error) {
          // ESRCH is expected if the group already exited. Keep other failures
          // visible and still try the direct child before releasing the pipes.
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            stderr += `\nFailed to terminate npm process group: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
      }
      child.kill(signal);
    };
    const untrackGroup = IS_WINDOWS ? () => {} : trackPosixGroup(terminatePosixGroup);

    const timer = setTimeout(() => {
      timedOut = true;
      if (IS_WINDOWS) {
        forceKillTimer = setTimeout(() => {
          child.kill('SIGKILL');
          child.stdout?.destroy();
          child.stderr?.destroy();
          settle(124);
        }, TERMINATION_GRACE_MS);
        if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
          execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            timeout: TERMINATION_GRACE_MS,
            windowsHide: true,
            shell: false,
            env: sanitizeEnv(process.env),
          }, (error) => {
            if (error && !settled) stderr += `\nFailed to terminate npm process tree: ${error.message}`;
          });
        }
      } else {
        forceKillTimer = setTimeout(() => {
          terminatePosixGroup('SIGKILL');
          child.stdout?.destroy();
          child.stderr?.destroy();
          settle(124);
        }, TERMINATION_GRACE_MS);
        terminatePosixGroup('SIGTERM');
      }
    }, resolveInstallTimeoutMs());

    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    let settled = false;
    const settle = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      untrackGroup();
      resolve({
        code: timedOut ? 124 : (typeof code === 'number' ? code : 1),
        stdout,
        stderr: stderr || (spawnError ? String(spawnError.message) : ''),
        timedOut,
      });
    };

    child.on('error', (error) => { spawnError = error; settle(null); });
    child.on('close', (code) => {
      if (!IS_WINDOWS && timedOut && forceKillTimer !== undefined) return;
      settle(code);
    });
  });
}
